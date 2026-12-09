import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import Dexie from "dexie"
import { ATTACHMENT_SINGLE_REQUEST_MAX_BYTES, AuthErrorCodes } from "@threahq/types"
import { attachmentsApi } from "@/api"
import { ApiError } from "@/api/client"
import { ThreaDatabase, accountDbName, db, getActiveDb, type CachedUploadJob } from "@/db"
import { setActiveDb } from "@/db/database"
import { getAttachmentRef, clearAttachmentRefCache } from "@/lib/crypto/attachment-crypto"
import * as xhrTransport from "./xhr-upload"
import { XhrNetworkError } from "./xhr-upload"
import {
  startUpload,
  waitForReservation,
  removeUpload,
  releaseUploads,
  retryUpload,
  resumeWorkspaceUploads,
  resetUploadManager,
  findUploadJob,
  getUploadJobByAttachmentId,
  subscribeUploads,
  resumeUploadFromHandle,
  resumeUploadWithFile,
} from "./upload-manager"

const WS = "ws_test"

function makeFile(name = "doc.txt", content = "hello world", type = "text/plain"): File {
  return new File([content], name, { type })
}

function mockReserve(id = "attach_1") {
  return vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => ({
    attachment: {
      id,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      safetyStatus: "pending_upload",
    } as never,
    upload: { method: "POST" as const, url: `/api/workspaces/${WS}/attachments/${id}/content`, field: "file" as const },
  }))
}

/** Wait until the job for `id` reaches `status` (or disappears when null). */
function waitForJobStatus(id: string, status: string | null): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      const job = findUploadJob(id)
      if (status === null ? !job : job?.status === status) {
        unsubscribe()
        resolve()
      }
    }
    const unsubscribe = subscribeUploads(check)
    check()
  })
}

describe("upload-manager", () => {
  beforeEach(async () => {
    resetUploadManager()
    clearAttachmentRefCache()
    await db.uploadJobs.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it("reserves an id, persists the job, streams the bytes, and settles", async () => {
    mockReserve("attach_ok")
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(async ({ onProgress }) => {
      onProgress?.(0.5)
      onProgress?.(1)
      return { status: 201, body: { attachment: { id: "attach_ok" } } }
    })

    const job = startUpload(WS, makeFile())
    expect(job.status).toBe("reserving")

    const reserved = await waitForReservation(job.jobId)
    expect(reserved.attachmentId).toBe("attach_ok")
    expect(reserved.status).toBe("uploading")
    // Durable from reservation on — a reload would resume this transfer.
    expect(await db.uploadJobs.get("attach_ok")).toMatchObject({ workspaceId: WS, status: "pending" })

    await waitForJobStatus(job.jobId, "uploaded")
    expect(xhr).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining(`/attachments/attach_ok/content`) })
    )
    // Settled: nothing left to resume.
    expect(await db.uploadJobs.get("attach_ok")).toBeUndefined()
  })

  it("a released job keeps uploading and frees itself when it settles (send-while-uploading)", async () => {
    mockReserve("attach_sent")
    let finishUpload!: () => void
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
          finishUpload = () => resolve({ status: 201, body: {} })
        })
    )

    const job = startUpload(WS, makeFile())
    await waitForReservation(job.jobId)

    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(1))

    // The composer sent the message and cleared — the transfer must survive.
    releaseUploads([job.jobId])
    expect(findUploadJob(job.jobId)?.status).toBe("uploading")

    finishUpload()
    await waitForJobStatus(job.jobId, null)
    expect(getUploadJobByAttachmentId("attach_sent")).toBeUndefined()
  })

  it.each([
    ["a local preview", 1024 * 1024, "blob:preview"],
    ["no local preview", 150 * 1024 * 1024, undefined],
  ] as const)("should give an image %s when it is %i bytes", (_case, sizeBytes, previewUrl) => {
    Object.defineProperty(URL, "createObjectURL", { value: () => "blob:preview", configurable: true })
    vi.spyOn(attachmentsApi, "reserve").mockReturnValue(new Promise(() => {}))
    const file = new File(["x"], "shot.png", { type: "image/png" })
    Object.defineProperty(file, "size", { value: sizeBytes })

    const job = startUpload(WS, file)
    expect(findUploadJob(job.jobId)?.previewUrl).toBe(previewUrl)
    removeUpload(job.jobId)
    Reflect.deleteProperty(URL, "createObjectURL")
  })

  it("cancel aborts the transfer and deletes the reservation", async () => {
    mockReserve("attach_cancel")
    const del = vi.spyOn(attachmentsApi, "delete").mockResolvedValue(undefined)
    let aborted = false
    vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true
            reject(new DOMException("Aborted", "AbortError"))
          })
        })
    )

    const job = startUpload(WS, makeFile())
    await waitForReservation(job.jobId)
    await vi.waitFor(() => expect(aborted || xhrTransport.xhrUpload !== undefined).toBe(true))
    // Wait until the transfer actually started before cancelling.
    await vi.waitFor(() => expect(vi.mocked(xhrTransport.xhrUpload)).toHaveBeenCalledTimes(1))

    removeUpload("attach_cancel")
    expect(aborted).toBe(true)
    expect(findUploadJob("attach_cancel")).toBeUndefined()
    await vi.waitFor(async () => {
      expect(del).toHaveBeenCalledWith(WS, "attach_cancel")
      expect(await db.uploadJobs.get("attach_cancel")).toBeUndefined()
    })
  })

  it("cancel landing during the reserve/persist window leaves no orphaned reservation or IDB row", async () => {
    const del = vi.spyOn(attachmentsApi, "delete").mockResolvedValue(undefined)
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 201, body: {} })
    let jobId!: string
    vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => {
      // The × lands while the reservation round-trip is still in flight — the
      // job carries no attachmentId yet, so removeUpload can't clean up the
      // durable bits; the in-flight flow must undo them itself. (The tick
      // defer lets startUpload return first so the test knows the jobId.)
      await new Promise((r) => setTimeout(r, 0))
      removeUpload(jobId)
      return {
        attachment: { id: "attach_orphan", ...input } as never,
        upload: { method: "POST" as const, url: "/x", field: "file" as const },
      }
    })

    const job = startUpload(WS, makeFile())
    jobId = job.jobId

    await vi.waitFor(async () => {
      expect(del).toHaveBeenCalledWith(WS, "attach_orphan")
      expect(await db.uploadJobs.get("attach_orphan")).toBeUndefined()
    })
    // Nothing to resume: a reload must not resurrect the cancelled upload.
    await resumeWorkspaceUploads(WS)
    expect(getUploadJobByAttachmentId("attach_orphan")).toBeUndefined()
  })

  it("a malware-blocked verdict frees the local job so the summary state drives the chip", async () => {
    mockReserve("attach_blocked")
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({
      status: 400,
      body: { error: "Attachment is quarantined due to malware scan", code: "attachment_blocked" },
    })
    const report = vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)

    const job = startUpload(WS, makeFile())
    await waitForJobStatus(job.jobId, null)

    // No local job left: the chip falls through to the message summary
    // ("Blocked by malware scan") — identical to every other viewer, with no
    // retryable-looking "Upload failed" on the uploader's own device.
    expect(getUploadJobByAttachmentId("attach_blocked")).toBeUndefined()
    expect(await db.uploadJobs.get("attach_blocked")).toBeUndefined()
    expect(report).not.toHaveBeenCalled()
  })

  it("a terminal rejection marks the job failed, persists it, and reports to the server", async () => {
    mockReserve("attach_fail")
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 400, body: { error: "size mismatch" } })
    const report = vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)

    const job = startUpload(WS, makeFile())
    await waitForJobStatus(job.jobId, "error")

    expect(findUploadJob(job.jobId)?.error).toBe("size mismatch")
    // Failure is durable (resume shows it as failed) and server-visible
    // (viewers of a message that bound the id see "Upload failed").
    expect(await db.uploadJobs.get("attach_fail")).toMatchObject({ status: "failed" })
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(WS, "attach_fail", "size mismatch"))
  })

  it("a reservation refused because the account moved leaves the file alone, not marked failed", async () => {
    // The account that picked this file switched away mid-reservation. A 4xx is
    // normally terminal, but this one says nothing about the payload: the bytes
    // are still that account's to send, so its owner must not be shown a failed
    // upload — and the server must not be told the upload failed.
    vi.spyOn(attachmentsApi, "reserve").mockRejectedValue(
      new ApiError(409, AuthErrorCodes.ACCOUNT_MISMATCH, "This browser is signed in as a different account")
    )
    const report = vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)

    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(attachmentsApi.reserve).toHaveBeenCalled())
    await Promise.resolve()

    expect({ job: findUploadJob(job.jobId), reports: report.mock.calls }).toEqual({
      job: expect.objectContaining({ status: "reserving" }),
      reports: [],
    })
  })

  it("network errors retry with backoff and can still succeed", async () => {
    vi.useFakeTimers()
    mockReserve("attach_retry")
    const xhr = vi
      .spyOn(xhrTransport, "xhrUpload")
      .mockRejectedValueOnce(new XhrNetworkError())
      .mockResolvedValueOnce({ status: 201, body: {} })

    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(1))

    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
  })

  it("waits out a 429 on the byte stream and succeeds — pacing, not failure", async () => {
    vi.useFakeTimers()
    mockReserve("attach_paced")
    const xhr = vi
      .spyOn(xhrTransport, "xhrUpload")
      .mockResolvedValueOnce({ status: 429, body: { error: "Rate limit exceeded" } })
      .mockResolvedValueOnce({ status: 429, body: { error: "Rate limit exceeded" } })
      .mockResolvedValueOnce({ status: 201, body: {} })

    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(1))

    // The rate-limit schedule (5s, then 15s) — deliberately longer than the
    // whole network backoff, which a 429 must not consume.
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
  })

  it("caps concurrent byte streams at three; the rest queue and start as slots free", async () => {
    let nextId = 0
    vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => ({
      attachment: { id: `attach_q${++nextId}`, filename: input.filename } as never,
      upload: { method: "POST" as const, url: "/x", field: "file" as const },
    }))
    const settlers: Array<() => void> = []
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(
      () =>
        new Promise((resolve) => {
          settlers.push(() => resolve({ status: 201, body: {} }))
        })
    )

    const jobs = Array.from({ length: 5 }, () => startUpload(WS, makeFile()))
    for (const job of jobs) await waitForReservation(job.jobId)

    // All five are reserved (send can bind every id), but only three stream.
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(3))
    expect(settlers).toHaveLength(3)

    settlers.shift()!()
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(4))
    settlers.shift()!()
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(5))
    while (settlers.length > 0) settlers.shift()!()
    for (const job of jobs) await waitForJobStatus(job.jobId, "uploaded")
  })

  it("network-failed jobs auto-heal when connectivity returns (online event)", async () => {
    vi.useFakeTimers()
    mockReserve("attach_heal")
    vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockRejectedValue(new XhrNetworkError()) // every quick retry fails
    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(xhr).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(30_000) // exhaust 2s/5s/15s backoff
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("error"))
    expect(findUploadJob(job.jobId)?.retryable).toBe(true)
    vi.useRealTimers()

    // The tunnel ends: connectivity returns and the job heals itself.
    xhr.mockResolvedValue({ status: 201, body: {} })
    window.dispatchEvent(new Event("online"))
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
  })

  it("retryUpload restarts a failed job from its locally-held bytes", async () => {
    mockReserve("attach_manual_retry")
    vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)
    const xhr = vi
      .spyOn(xhrTransport, "xhrUpload")
      .mockResolvedValueOnce({ status: 422, body: { error: "nope" } })
      .mockResolvedValueOnce({ status: 201, body: {} })

    const job = startUpload(WS, makeFile())
    await waitForJobStatus(job.jobId, "error")

    await retryUpload("attach_manual_retry")
    await waitForJobStatus(job.jobId, "uploaded")
    expect(xhr).toHaveBeenCalledTimes(2)
  })

  it("should keep a released job and its bytes when its upload fails, so retryUpload can finish it", async () => {
    mockReserve("attach_sent_fail")
    vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)
    let rejectUpload!: () => void
    const xhr = vi
      .spyOn(xhrTransport, "xhrUpload")
      .mockImplementationOnce(
        () => new Promise((resolve) => (rejectUpload = () => resolve({ status: 422, body: { error: "nope" } })))
      )
      .mockResolvedValueOnce({ status: 201, body: {} })

    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(1))
    releaseUploads([job.jobId])
    rejectUpload()
    await waitForJobStatus(job.jobId, "error")
    const failed = findUploadJob(job.jobId)

    await retryUpload("attach_sent_fail")
    await waitForJobStatus(job.jobId, null)
    expect({ failed, uploads: xhr.mock.calls.length }).toEqual({
      failed: expect.objectContaining({ status: "error", released: true }),
      uploads: 2,
    })
  })

  it("should keep reserving and settle when the reservation answers 429 before succeeding", async () => {
    vi.useFakeTimers()
    const succeed = mockReserve("attach_reserve_paced").getMockImplementation()!
    const reserve = vi
      .spyOn(attachmentsApi, "reserve")
      .mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Rate limit exceeded"))
      .mockImplementation(succeed)
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 201, body: {} })

    const job = startUpload(WS, makeFile())
    await vi.waitFor(() => expect(reserve).toHaveBeenCalledTimes(1))
    const whileWaiting = findUploadJob(job.jobId)?.status

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
    expect({ whileWaiting, reserves: reserve.mock.calls.length }).toEqual({ whileWaiting: "reserving", reserves: 2 })
  })

  it("resumes persisted jobs after a reload: pending and retryably-failed rows restart, terminal ones stay dead", async () => {
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 201, body: {} })
    const row = (
      attachmentId: string,
      filename: string,
      extra: { status: "pending" | "failed"; error?: string; retryable?: boolean }
    ) => ({
      attachmentId,
      workspaceId: WS,
      filename,
      mimeType: "text/plain",
      sizeBytes: 4,
      e2e: false,
      blob: new Blob(["data"], { type: "text/plain" }),
      createdAt: Date.now(),
      ...extra,
    })
    await db.uploadJobs.bulkPut([
      row("attach_resume", "resume.txt", { status: "pending" }),
      // Network-class failure from a previous session (an app kill mid-stream):
      // reopening IS the back-online moment, so it restarts like a pending row.
      // A legacy row without the flag gets the same benefit of the doubt.
      row("attach_heal", "heal.txt", { status: "failed", error: "Network error during upload", retryable: true }),
      row("attach_legacy", "legacy.txt", { status: "failed", error: "Network error during upload" }),
      row("attach_dead", "dead.txt", { status: "failed", error: "size mismatch", retryable: false }),
    ])

    await resumeWorkspaceUploads(WS)

    await vi.waitFor(() => {
      // One exact set: proves the three restartable rows streamed AND that
      // attach_dead did not (INV-23/24).
      const requested = xhr.mock.calls.map((call) => call[0].url.split("/attachments/")[1]).sort()
      expect(requested).toEqual(["attach_heal/content", "attach_legacy/content", "attach_resume/content"])
    })
    const dead = getUploadJobByAttachmentId("attach_dead")
    expect(dead).toMatchObject({ status: "error", error: "size mismatch", retryable: false })
    await vi.waitFor(async () => expect(await db.uploadJobs.get("attach_resume")).toBeUndefined())
  })

  it("E2E: encrypts before reserving, declares the ciphertext size, and keeps the key in the memory bridge", async () => {
    const reserve = mockReserve("attach_e2e")
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 201, body: {} })

    const plaintext = "super secret plans"
    const job = startUpload(WS, makeFile("plans.txt", plaintext), { e2e: true })
    await waitForJobStatus(job.jobId, "uploaded")

    const input = reserve.mock.calls[0][1]
    expect(input.e2e).toBe(true)
    expect(input.filename).toBe("encrypted")
    // AES-GCM ciphertext (plaintext + tag) — never the plaintext length.
    expect(input.sizeBytes).toBeGreaterThan(plaintext.length)

    // The IDB copy is ciphertext, the ref bridge holds the key + real facts.
    const row = await db.uploadJobs.get("attach_e2e")
    expect(row).toBeUndefined() // settled — deleted
    const ref = getAttachmentRef("attach_e2e")
    expect(ref).toMatchObject({ filename: "plans.txt", sizeBytes: plaintext.length })
  })

  it("should persist only ciphertext in the upload job when the stream is E2E", async () => {
    mockReserve("attach_e2e_job")
    vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 201, body: {} })
    const put = vi.spyOn(db.uploadJobs, "put")

    const plaintext = "super secret plans"
    const job = startUpload(WS, makeFile("plans.txt", plaintext), { e2e: true })
    await waitForJobStatus(job.jobId, "uploaded")

    const storedBlobs = put.mock.calls.map(([row]) => row.blob).filter((blob): blob is Blob => blob !== undefined)
    const readText = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = () => reject(reader.error)
        reader.readAsText(blob)
      })
    const stored = await Promise.all(storedBlobs.map(async (blob) => ({ type: blob.type, text: await readText(blob) })))
    expect(stored).toEqual([{ type: "application/octet-stream", text: expect.not.stringContaining(plaintext) }])
  })
})

describe("upload-manager across an account switch", () => {
  const ACCOUNT_A = "workos_upload_a"
  const ACCOUNT_B = "workos_upload_b"
  const opened: ThreaDatabase[] = []
  let originalDb: ThreaDatabase

  function openAccountDatabase(owner: string): ThreaDatabase {
    const database = new ThreaDatabase(accountDbName(owner), owner)
    opened.push(database)
    return database
  }

  beforeEach(() => {
    originalDb = getActiveDb()
    resetUploadManager()
  })

  afterEach(async () => {
    setActiveDb(originalDb)
    resetUploadManager()
    vi.restoreAllMocks()
    for (const database of opened.splice(0)) {
      database.close()
      await Dexie.delete(database.name)
    }
  })

  it("leaves a half-sent transfer in its own account's database and resumes it on the way back", async () => {
    mockReserve("attach_switch")
    // Never settles and ignores the abort: the transfer is still mid-stream when
    // the account leaves, which is the case the switch has to survive.
    const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(() => new Promise(() => {}))

    const accountA = openAccountDatabase(ACCOUNT_A)
    setActiveDb(accountA)
    const job = startUpload(WS, makeFile("half-sent.txt"))
    await waitForReservation(job.jobId)
    await vi.waitFor(async () => expect(await accountA.uploadJobs.get("attach_switch")).toBeDefined())

    // Away to B — the switch's teardown, then B's own connect resume. B has no
    // row to find: A's bytes are in A's database, not in the one B is reading.
    resetUploadManager()
    setActiveDb(openAccountDatabase(ACCOUNT_B))
    await resumeWorkspaceUploads(WS)
    expect(getUploadJobByAttachmentId("attach_switch")).toBeUndefined()
    expect(await db.uploadJobs.toArray()).toEqual([])
    expect(xhr).toHaveBeenCalledTimes(1)

    // Back to A: the row was A's the whole time, and the transfer restarts.
    resetUploadManager()
    setActiveDb(accountA)
    await resumeWorkspaceUploads(WS)
    await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(2))
    expect(getUploadJobByAttachmentId("attach_switch")).toMatchObject({
      workspaceId: WS,
      attachmentId: "attach_switch",
      filename: "half-sent.txt",
    })
  })
})

const PART = 4

function mockMultipartReserve(id: string) {
  return vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => ({
    attachment: { id, filename: input.filename, sizeBytes: input.sizeBytes } as never,
    upload: { method: "POST" as const, url: `/api/workspaces/${WS}/attachments/${id}/content`, field: "file" as const },
    multipart: { partSizeBytes: PART, partCount: Math.ceil(input.sizeBytes / PART) },
  }))
}

/** Sign/PUT/complete seams over an in-memory set of landed parts. */
function fakeMultipartServer(
  options: {
    landed?: number[]
    partStatus?: (partNumber: number, attempt: number, url: string) => number | Error
  } = {}
) {
  const landed = new Set(options.landed ?? [])
  const attempts = new Map<number, number>()
  let signCalls = 0
  const sign = vi.spyOn(attachmentsApi, "signUploadParts").mockImplementation(async (_ws, _id, partNumbers) => {
    signCalls++
    return {
      status: 200,
      body: {
        parts: partNumbers.map((n) => ({
          partNumber: n,
          url: `https://storage.test/part-${n}?sig=${signCalls}`,
          sizeBytes: PART,
        })),
        uploaded: [...landed].map((n) => ({ partNumber: n, sizeBytes: PART })),
        expiresIn: 3600,
      },
    }
  })
  const put = vi.spyOn(xhrTransport, "xhrPut").mockImplementation(async ({ url }) => {
    const partNumber = Number(/part-(\d+)/.exec(url)![1])
    const attempt = (attempts.get(partNumber) ?? 0) + 1
    attempts.set(partNumber, attempt)
    const outcome = options.partStatus?.(partNumber, attempt, url) ?? 200
    if (outcome instanceof Error) throw outcome
    if (outcome === 200) landed.add(partNumber)
    return { status: outcome, body: null }
  })
  const complete = vi
    .spyOn(attachmentsApi, "completeMultipartUpload")
    .mockResolvedValue({ status: 201, body: { attachment: {} } })
  const putParts = () => put.mock.calls.map(([params]) => Number(/part-(\d+)/.exec(params.url)![1]))
  return { sign, put, complete, putParts }
}

function makeBigFile(size = 10): File {
  return new File(["x".repeat(size)], "big.bin", { type: "application/octet-stream" })
}

describe("upload-manager multipart", () => {
  beforeEach(async () => {
    resetUploadManager()
    await db.uploadJobs.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it("should upload every part and complete when the reservation offers multipart", async () => {
    mockMultipartReserve("attach_mp")
    const { sign, put, complete } = fakeMultipartServer()
    const single = vi.spyOn(xhrTransport, "xhrUpload")
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    put.mockImplementation(async () => {
      await gate
      return { status: 200, body: null }
    })

    const job = startUpload(WS, makeBigFile())
    await waitForReservation(job.jobId)
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(3))
    const row = await db.uploadJobs.get("attach_mp")
    expect({ blob: row?.blob, multipart: row?.multipart }).toEqual({
      blob: undefined,
      multipart: { partSizeBytes: PART, partCount: 3 },
    })

    release()
    await waitForJobStatus(job.jobId, "uploaded")
    expect({
      puts: put.mock.calls.map(([params]) => ({ url: params.url, size: params.blob.size })),
      signed: sign.mock.calls.map((call) => call[2]),
      completes: complete.mock.calls.length,
      singleRequests: single.mock.calls.length,
      row: await db.uploadJobs.get("attach_mp"),
    }).toEqual({
      puts: [
        { url: "https://storage.test/part-1?sig=2", size: 4 },
        { url: "https://storage.test/part-2?sig=2", size: 4 },
        { url: "https://storage.test/part-3?sig=2", size: 2 },
      ],
      signed: [[], [1, 2, 3]],
      completes: 1,
      singleRequests: 0,
      row: undefined,
    })
  })

  it("should skip parts the server already holds", async () => {
    mockMultipartReserve("attach_skip")
    const { sign, putParts } = fakeMultipartServer({ landed: [1, 3] })

    const job = startUpload(WS, makeBigFile())
    await waitForJobStatus(job.jobId, "uploaded")
    expect({ puts: putParts(), signed: sign.mock.calls.map((call) => call[2]) }).toEqual({
      puts: [2],
      signed: [[], [2]],
    })
  })

  it("should request a fresh URL when a part PUT answers 403, then finish", async () => {
    vi.useFakeTimers()
    mockMultipartReserve("attach_403")
    const { put, putParts } = fakeMultipartServer({
      partStatus: (n, attempt) => (n === 2 && attempt === 1 ? 403 : 200),
    })

    const job = startUpload(WS, makeBigFile())
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(3))
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
    expect({ puts: putParts(), retriedUrl: put.mock.calls[3]![0].url }).toEqual({
      puts: [1, 2, 3, 2],
      retriedUrl: "https://storage.test/part-2?sig=4",
    })
  })

  it("should end in a retryable error when the budget is spent, and retryUpload resumes by skipping landed parts", async () => {
    vi.useFakeTimers()
    mockMultipartReserve("attach_spent")
    const report = vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)
    let linkDown = true
    const { put, putParts } = fakeMultipartServer({
      partStatus: (n) => (n === 2 && linkDown ? new XhrNetworkError() : 200),
    })

    const job = startUpload(WS, makeBigFile())
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(3))
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("error"))
    expect({
      job: findUploadJob(job.jobId),
      reports: report.mock.calls,
    }).toMatchObject({
      job: { error: "Network error during upload", retryable: true },
      reports: [[WS, "attach_spent", "Network error during upload"]],
    })

    vi.useRealTimers()
    linkDown = false
    const before = put.mock.calls.length
    await retryUpload(job.jobId)
    await vi.waitFor(() => expect(findUploadJob(job.jobId)?.status).toBe("uploaded"))
    expect(putParts().slice(before)).toEqual([2])
  })

  it("should abort all in-flight parts when the upload is removed", async () => {
    mockMultipartReserve("attach_rm")
    const del = vi.spyOn(attachmentsApi, "delete").mockResolvedValue(undefined)
    const { put } = fakeMultipartServer()
    let aborted = 0
    put.mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted++
            reject(new DOMException("Aborted", "AbortError"))
          })
        })
    )

    const job = startUpload(WS, makeBigFile())
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(3))
    removeUpload(job.jobId)
    expect(aborted).toBe(3)
    await vi.waitFor(() => expect(del).toHaveBeenCalledWith(WS, "attach_rm"))
    expect(findUploadJob(job.jobId)).toBeUndefined()
  })

  /** First session lands parts 1 and 3, part 2 hangs; then the page reloads. */
  async function uploadHalfThenReload(id: string, file: File, handle?: FileSystemFileHandle) {
    mockMultipartReserve(id)
    const server = fakeMultipartServer()
    server.put.mockImplementation(({ url, signal }) => {
      if (!url.includes("part-2")) return Promise.resolve({ status: 200, body: null })
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
      )
    })
    startUpload(WS, file)
    await vi.waitFor(() => expect(server.put).toHaveBeenCalledTimes(3))
    resetUploadManager()
    vi.restoreAllMocks()
    if (handle) {
      // fake-indexeddb cannot clone a handle with methods, so the stored row is read back with one.
      const row = { ...(await db.uploadJobs.get(id))!, handle }
      const realGet = db.uploadJobs.get.bind(db.uploadJobs)
      const realWhere = db.uploadJobs.where.bind(db.uploadJobs)
      vi.spyOn(db.uploadJobs, "where").mockImplementation(((index: string) =>
        index === "workspaceId" ? { equals: () => ({ toArray: async () => [row] }) } : realWhere(index)) as never)
      vi.spyOn(db.uploadJobs, "get").mockImplementation((async (key: string) =>
        key === id ? row : realGet(key)) as never)
    }
    const update = vi.spyOn(db.uploadJobs, "update")
    const resumed = fakeMultipartServer({ landed: [1, 3] })
    await resumeWorkspaceUploads(WS)
    return { ...resumed, update }
  }

  function fakeHandle(
    file: File | Error,
    permission: { query: PermissionState; request?: PermissionState }
  ): FileSystemFileHandle {
    return {
      kind: "file",
      name: "big.bin",
      getFile: async () => {
        if (file instanceof Error) throw file
        return file
      },
      queryPermission: async () => permission.query,
      requestPermission: async () => permission.request ?? "denied",
    } as unknown as FileSystemFileHandle
  }

  it("should continue without user action after a reload when the stored handle still has permission", async () => {
    const handle = fakeHandle(makeDatedFile("abcdefghij"), { query: "granted" })
    const { put } = await uploadHalfThenReload("attach_handle", makeDatedFile("abcdefghij"), handle)

    await waitForJobStatus("attach_handle", null)
    expect(put.mock.calls.map(([params]) => params.url)).toEqual(["https://storage.test/part-2?sig=2"])
  })

  it("should resume when the user grants permission", async () => {
    const handle = fakeHandle(makeDatedFile("abcdefghij"), { query: "prompt", request: "granted" })
    const { put } = await uploadHalfThenReload("attach_grant", makeDatedFile("abcdefghij"), handle)
    await waitForJobStatus("attach_grant", "needs_file")

    const result = await resumeUploadFromHandle("attach_grant")
    await waitForJobStatus("attach_grant", null)
    expect({ result, puts: put.mock.calls.map(([params]) => params.url) }).toEqual({
      result: "resumed",
      puts: ["https://storage.test/part-2?sig=2"],
    })
  })

  it.each([
    ["the file behind the handle changed", makeDatedFile("Xbcdefghij")],
    ["the file behind the handle is gone", new DOMException("gone", "NotFoundError")],
  ])("should fall back to needs_file and forget the stored handle when %s", async (_case, behind) => {
    const handle = fakeHandle(behind, { query: "granted", request: "granted" })
    const { put, update } = await uploadHalfThenReload("attach_moved", makeDatedFile("abcdefghij"), handle)
    await waitForJobStatus("attach_moved", "needs_file")

    expect({
      job: getUploadJobByAttachmentId("attach_moved"),
      fromHandle: await resumeUploadFromHandle("attach_moved"),
      puts: put.mock.calls.length,
      updates: update.mock.calls,
    }).toMatchObject({
      job: { status: "needs_file", hasFileHandle: false },
      fromHandle: "unavailable",
      puts: 0,
      updates: [["attach_moved", { handle: undefined }]],
    })
  })

  function makeDatedFile(content: string, lastModified = 1_700_000_000_000): File {
    return new File([content], "big.bin", { type: "application/octet-stream", lastModified })
  }

  it("should answer mismatch and leave the job needs_file when the re-picked file has the same size but different content", async () => {
    const { put } = await uploadHalfThenReload("attach_repick", makeDatedFile("abcdefghij"))
    await waitForJobStatus("attach_repick", "needs_file")

    const result = await resumeUploadWithFile("attach_repick", makeDatedFile("Xbcdefghij"))
    expect({ result, job: getUploadJobByAttachmentId("attach_repick")?.status, puts: put.mock.calls.length }).toEqual({
      result: "mismatch",
      job: "needs_file",
      puts: 0,
    })
  })

  describe("device copy", () => {
    const FREE = { quota: 1_000_000, usage: 0 }

    function stubEstimate(estimate: () => Promise<StorageEstimate>) {
      Object.defineProperty(navigator, "storage", { value: { estimate }, configurable: true })
    }

    afterEach(() => {
      Reflect.deleteProperty(navigator, "storage")
    })

    function holdParts(put: ReturnType<typeof fakeMultipartServer>["put"]) {
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      put.mockImplementation(async () => {
        await gate
        return { status: 200, body: null }
      })
      return release
    }

    const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

    it("should keep a device copy when the file fits the budget and there is no handle", async () => {
      stubEstimate(async () => FREE)
      mockMultipartReserve("attach_copy")
      const { put } = fakeMultipartServer()
      const release = holdParts(put)

      const job = startUpload(WS, makeBigFile())
      // fake-indexeddb stores a Blob as a plain object, so presence is what can be checked.
      await vi.waitFor(async () => expect((await db.uploadJobs.get("attach_copy"))?.blob).toBeDefined())
      release()
      await waitForJobStatus(job.jobId, "uploaded")
      expect(await db.uploadJobs.get("attach_copy")).toBeUndefined()
    })

    it("should not recreate the row when the upload is removed before the device copy lands", async () => {
      let answerEstimate!: (estimate: StorageEstimate) => void
      const estimate = vi.fn(() => new Promise<StorageEstimate>((resolve) => (answerEstimate = resolve)))
      stubEstimate(estimate)
      mockMultipartReserve("attach_gone")
      vi.spyOn(attachmentsApi, "delete").mockResolvedValue(undefined)
      holdParts(fakeMultipartServer().put)

      const job = startUpload(WS, makeBigFile())
      await vi.waitFor(() => expect(estimate).toHaveBeenCalled())
      removeUpload(job.jobId)
      await vi.waitFor(async () => expect(await db.uploadJobs.get("attach_gone")).toBeUndefined())
      answerEstimate(FREE)
      await settle()
      expect(await db.uploadJobs.get("attach_gone")).toBeUndefined()
    })

    it.each([
      ["free space is short", { quota: 30, usage: 0 }, makeBigFile()],
      ["the file is over the cap", { quota: 64 * 1024 ** 3, usage: 0 }, oversizedFile()],
      ["estimate is missing", null, makeBigFile()],
      ["estimate reports no usage", { quota: 1_000_000 }, makeBigFile()],
    ] as const)("should not copy when %s", async (_case, estimate, file) => {
      if (estimate) stubEstimate(async () => estimate)
      vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => ({
        attachment: { id: "attach_nocopy", filename: input.filename, sizeBytes: input.sizeBytes } as never,
        upload: { method: "POST" as const, url: "/unused", field: "file" as const },
        multipart: { partSizeBytes: 1024 ** 3, partCount: Math.ceil(input.sizeBytes / 1024 ** 3) },
      }))
      const { put } = fakeMultipartServer()
      holdParts(put)

      startUpload(WS, file)
      await vi.waitFor(() => expect(put).toHaveBeenCalled())
      await settle()
      const row = await db.uploadJobs.get("attach_nocopy")
      expect(row?.blob).toBeUndefined()
    })

    it("should resume a copied multipart upload through the part transfer after a reload", async () => {
      const row = {
        attachmentId: "attach_copied",
        workspaceId: WS,
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 10,
        e2e: false,
        multipart: { partSizeBytes: PART, partCount: 3 },
        blob: makeBigFile(),
        status: "pending" as const,
        createdAt: Date.now(),
      }
      // fake-indexeddb cannot round-trip a Blob, so the row is read back with real bytes.
      vi.spyOn(db.uploadJobs, "where").mockReturnValue({
        equals: () => ({ toArray: async () => [row] }),
      } as never)
      vi.spyOn(db.uploadJobs, "get").mockResolvedValue(row as never)
      const { putParts } = fakeMultipartServer({ landed: [1, 3] })
      const single = vi.spyOn(xhrTransport, "xhrUpload")

      await resumeWorkspaceUploads(WS)
      await waitForJobStatus("attach_copied", null)
      expect({ puts: putParts(), singleRequests: single.mock.calls.length }).toEqual({ puts: [2], singleRequests: 0 })
    })
  })

  function oversizedFile(): File {
    const file = makeBigFile()
    Object.defineProperty(file, "size", { value: 1024 ** 3 + 1 })
    return file
  }

  describe("while another tab sends the upload", () => {
    type LockCallback = (lock: Lock | null) => unknown

    /** A per-origin Web Locks stand-in: `holdElsewhere` plays a second tab mid-transfer. */
    function installLocks() {
      const tails = new Map<string, Promise<unknown>>()
      const queued = new Map<string, number>()
      const request = (name: string, optionsOrCallback: LockOptions | LockCallback, maybeCallback?: LockCallback) => {
        const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback
        const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback!
        if (options.ifAvailable && (queued.get(name) ?? 0) > 0) return Promise.resolve().then(() => callback(null))
        queued.set(name, (queued.get(name) ?? 0) + 1)
        const run = (tails.get(name) ?? Promise.resolve()).then(() => callback({ name, mode: "exclusive" } as Lock))
        tails.set(
          name,
          run.finally(() => queued.set(name, queued.get(name)! - 1)).catch(() => {})
        )
        return run
      }
      Object.defineProperty(navigator, "locks", { value: { request }, configurable: true })
      return {
        holdElsewhere(attachmentId: string): () => void {
          let release!: () => void
          const gate = new Promise<void>((resolve) => (release = resolve))
          void request(`threa-upload-${attachmentId}`, () => gate)
          return release
        },
      }
    }

    afterEach(() => {
      Reflect.deleteProperty(navigator, "locks")
    })

    function pausedRow(attachmentId: string): CachedUploadJob {
      return {
        attachmentId,
        workspaceId: WS,
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 10,
        e2e: false,
        multipart: { partSizeBytes: PART, partCount: 3 },
        fingerprint: { sizeBytes: 10, lastModified: 1_700_000_000_000, headSha256: "unused" },
        status: "pending",
        createdAt: Date.now(),
      }
    }

    /** fake-indexeddb cannot round-trip a Blob or a handle, so the row is read back as given until deleted. */
    function serveRow(row: CachedUploadJob) {
      let current: CachedUploadJob | undefined = row
      const realGet = db.uploadJobs.get.bind(db.uploadJobs)
      vi.spyOn(db.uploadJobs, "where").mockReturnValue({
        equals: () => ({ toArray: async () => (current ? [current] : []) }),
      } as never)
      vi.spyOn(db.uploadJobs, "get").mockImplementation((async (key: string) =>
        key === row.attachmentId ? current : realGet(key)) as never)
      return { finishElsewhere: () => (current = undefined) }
    }

    it("should not show an upload as paused while another tab is sending it", async () => {
      const locks = installLocks()
      serveRow(pausedRow("attach_busy"))
      locks.holdElsewhere("attach_busy")

      await resumeWorkspaceUploads(WS)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(getUploadJobByAttachmentId("attach_busy")).toBeUndefined()
    })

    it("should take over when the other tab goes away", async () => {
      const locks = installLocks()
      serveRow({ ...pausedRow("attach_orphan"), blob: makeBigFile() })
      const release = locks.holdElsewhere("attach_orphan")
      const { putParts } = fakeMultipartServer({ landed: [1, 3] })

      await resumeWorkspaceUploads(WS)
      await new Promise((resolve) => setTimeout(resolve, 20))
      const whileHeld = getUploadJobByAttachmentId("attach_orphan")
      release()
      await vi.waitFor(() => expect(putParts()).toEqual([2]))
      await waitForJobStatus("attach_orphan", null)
      expect(whileHeld).toBeUndefined()
    })

    it.each([
      ["settle the paused job when the server has the file", null, null],
      ["fail the paused job when the server no longer has the attachment", new ApiError(404, "NOT_FOUND", ""), "error"],
      ["stay paused when the file is not shareable yet", new ApiError(403, "FORBIDDEN", ""), "needs_file"],
      ["stay paused when the server does not answer", new Error("offline"), "needs_file"],
    ])("should %s after another tab removes the stored row", async (_case, probeError, expected) => {
      await db.uploadJobs.put(pausedRow("attach_othertab"))
      const probe = vi.spyOn(attachmentsApi, "getDownloadUrl")
      if (probeError) probe.mockRejectedValue(probeError)
      else probe.mockResolvedValue("https://storage.test/done" as never)
      await resumeWorkspaceUploads(WS)
      await waitForJobStatus("attach_othertab", "needs_file")

      await db.uploadJobs.delete("attach_othertab")

      await vi.waitFor(() => expect(probe).toHaveBeenCalledWith(WS, "attach_othertab"))
      await waitForJobStatus("attach_othertab", expected)
    })
  })
})

describe("upload-manager size limits", () => {
  beforeEach(async () => {
    resetUploadManager()
    await db.uploadJobs.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("should reject an encrypted upload over the single-request cap without reading the file or calling reserve", async () => {
    const reserve = vi.spyOn(attachmentsApi, "reserve")
    const file = makeFile("huge.bin", "x")
    Object.defineProperty(file, "size", { value: ATTACHMENT_SINGLE_REQUEST_MAX_BYTES + 1 })
    const read = vi.spyOn(FileReader.prototype, "readAsArrayBuffer")
    const slice = vi.spyOn(file, "slice")

    const job = startUpload(WS, file, { e2e: true })
    await waitForJobStatus(job.jobId, "error")
    expect({
      job: findUploadJob(job.jobId),
      reserves: reserve.mock.calls.length,
      reads: read.mock.calls.length + slice.mock.calls.length,
    }).toMatchObject({
      job: { error: "Over the 100 MB limit", retryable: false },
      reserves: 0,
      reads: 0,
    })
  })

  it.each([
    [104857600, "Over the 100 MB limit"],
    [5368709120, "Over the 5 GB limit"],
  ])("should show the server's limit when reserve answers 400 with maxSizeBytes %i", async (maxSizeBytes, error) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: `Files over ${maxSizeBytes} bytes cannot be uploaded`,
              code: "ATTACHMENT_TOO_LARGE",
              details: { maxSizeBytes },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          )
      )
    )

    const job = startUpload(WS, makeFile("too-big.bin"))
    await waitForJobStatus(job.jobId, "error")
    expect(findUploadJob(job.jobId)).toMatchObject({ error, retryable: false })
  })
})
