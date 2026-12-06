/**
 * Stale reserved-upload sweep integration tests.
 *
 * The sweep is the safety net for uploads whose client died without reporting
 * failure: idle reserved/uploading rows flip to `failed` (so viewers stop
 * seeing a dead "Uploading…" chip), long-failed rows flip to `abandoned`
 * (bound ones stay as tombstones; never-bound zombies are deleted along with
 * their S3 objects), and orphaned scan-window rows are dropped.
 */

import { describe, test, expect, beforeAll, afterAll, mock } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember, setupTestDatabase, createTestStorage } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { AttachmentRepository, AttachmentUploadRepository, AttachmentService } from "../../src/features/attachments"
import { sql } from "../../src/db"
import { userId, workspaceId, streamId, attachmentId, messageId } from "../../src/lib/id"
import { AttachmentSafetyStatuses, AttachmentUploadStatuses } from "@threahq/types"

const HOUR_MS = 60 * 60 * 1000

describe("Attachment upload sweep", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Sweep Test Workspace",
        slug: `sweep-ws-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  function createService(storageDelete = mock(async () => {})) {
    const storage = { delete: storageDelete } as any
    const malwareScanner = { scan: mock(async () => ({ status: AttachmentSafetyStatuses.CLEAN })) } as any
    return { service: new AttachmentService(pool, storage, malwareScanner), storageDelete }
  }

  async function reserveVia(service: AttachmentService, opts?: { bindToMessage?: boolean }) {
    const id = attachmentId()
    await service.reserve({
      id,
      workspaceId: testWorkspaceId,
      uploadedBy: testUserId,
      filename: "stale.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 10,
      e2e: false,
      largeUploadsEnabled: false,
    })
    if (opts?.bindToMessage) {
      const msgId = messageId()
      await pool.query(sql`
        UPDATE attachments SET message_id = ${msgId}, stream_id = ${testStreamId} WHERE id = ${id}
      `)
    }
    return id
  }

  async function ageUploadRow(id: string, ageMs: number, status?: string) {
    if (status) {
      await pool.query(sql`
        UPDATE attachment_uploads
        SET updated_at = NOW() - make_interval(secs => ${ageMs / 1000}), status = ${status}
        WHERE attachment_id = ${id}
      `)
    } else {
      await pool.query(sql`
        UPDATE attachment_uploads
        SET updated_at = NOW() - make_interval(secs => ${ageMs / 1000})
        WHERE attachment_id = ${id}
      `)
    }
  }

  test("idle reserved rows flip to failed; bound ones emit a status event", async () => {
    const { service } = createService()
    const boundId = await reserveVia(service, { bindToMessage: true })
    const unboundId = await reserveVia(service)
    const freshId = await reserveVia(service)
    await ageUploadRow(boundId, 5 * HOUR_MS)
    await ageUploadRow(unboundId, 5 * HOUR_MS)

    await service.sweepStaleUploads()

    const bound = await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, boundId)
    const unbound = await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, unboundId)
    const fresh = await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, freshId)
    expect(bound?.status).toBe(AttachmentUploadStatuses.FAILED)
    expect(bound?.errorCode).toBe("stale")
    expect(unbound?.status).toBe(AttachmentUploadStatuses.FAILED)
    expect(fresh?.status).toBe(AttachmentUploadStatuses.RESERVED)

    // Only the bound attachment produced a viewer-facing event.
    const events = await pool.query(sql`
      SELECT payload FROM outbox
      WHERE event_type = 'attachment:upload_status_changed'
        AND payload->>'attachmentId' = ANY(${[boundId, unboundId]})
    `)
    expect(events.rows.map((r) => r.payload.attachmentId)).toEqual([boundId])
    expect(events.rows[0].payload).toMatchObject({
      uploadStatus: "failed",
      safetyStatus: "pending_upload",
      streamId: testStreamId,
    })
  })

  test("long-failed rows are abandoned: never-bound zombies deleted with their bytes, bound ones kept as tombstones", async () => {
    const { service, storageDelete } = createService()
    const boundId = await reserveVia(service, { bindToMessage: true })
    const unboundId = await reserveVia(service)
    await ageUploadRow(boundId, 8 * 24 * HOUR_MS, AttachmentUploadStatuses.FAILED)
    await ageUploadRow(unboundId, 8 * 24 * HOUR_MS, AttachmentUploadStatuses.FAILED)

    const result = await service.sweepStaleUploads()
    expect(result.abandoned).toBe(2)

    // Bound: tombstone stays so the message renders "upload failed" forever.
    const bound = await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, boundId)
    expect(bound?.status).toBe(AttachmentUploadStatuses.ABANDONED)
    expect(await AttachmentRepository.findById(pool, testWorkspaceId, boundId)).not.toBeNull()

    // Unbound: attachment row, tracking row, and S3 object are all gone.
    expect(await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, unboundId)).toBeNull()
    expect(await AttachmentRepository.findById(pool, testWorkspaceId, unboundId)).toBeNull()
    const deletedPaths = storageDelete.mock.calls.map((c: unknown[]) => c[0])
    expect(deletedPaths).toEqual([`${testWorkspaceId}/${unboundId}/stale.bin`])
  })

  describe("multipart uploads against real storage", () => {
    const MIB = 1024 * 1024
    const SIZE_BYTES = 33 * MIB

    function createStorageService() {
      const malwareScanner = { scan: mock(async () => ({ status: AttachmentSafetyStatuses.CLEAN })) } as any
      return new AttachmentService(pool, createTestStorage(), malwareScanner)
    }

    async function reserveMultipart(service: AttachmentService, opts?: { bindToMessage?: boolean; mimeType?: string }) {
      const id = attachmentId()
      await service.reserve({
        id,
        workspaceId: testWorkspaceId,
        uploadedBy: testUserId,
        filename: "large.bin",
        mimeType: opts?.mimeType ?? "application/octet-stream",
        sizeBytes: SIZE_BYTES,
        e2e: false,
        largeUploadsEnabled: true,
      })
      if (opts?.bindToMessage) {
        await pool.query(sql`
          UPDATE attachments SET message_id = ${messageId()}, stream_id = ${testStreamId} WHERE id = ${id}
        `)
      }
      return id
    }

    async function load(id: string) {
      const attachment = (await AttachmentRepository.findById(pool, testWorkspaceId, id))!
      const upload = (await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, id))!
      return { attachment, upload }
    }

    async function signAndPut(service: AttachmentService, id: string, partNumbers: number[]) {
      const signed = await service.signUploadParts({ ...(await load(id)), partNumbers })
      if (signed.status !== "signed") throw new Error(`sign failed: ${signed.status}`)
      for (const part of signed.parts) {
        const response = await fetch(part.url, { method: "PUT", body: Buffer.alloc(part.sizeBytes, part.partNumber) })
        await response.arrayBuffer()
        expect(response.status).toBe(200)
      }
      return signed
    }

    test("abandoning aborts every multipart upload and clears a bound tombstone's stored id", async () => {
      const service = createStorageService()
      const storage = createTestStorage()
      const boundId = await reserveMultipart(service, { bindToMessage: true })
      const unboundId = await reserveMultipart(service)
      await signAndPut(service, boundId, [3])
      await signAndPut(service, unboundId, [3])
      const bound = await load(boundId)
      const unbound = await load(unboundId)
      await ageUploadRow(boundId, 8 * 24 * HOUR_MS, AttachmentUploadStatuses.FAILED)
      await ageUploadRow(unboundId, 8 * 24 * HOUR_MS, AttachmentUploadStatuses.FAILED)

      await service.sweepStaleUploads()

      expect({
        boundParts: await storage.listUploadedParts(bound.attachment.storagePath, bound.upload.multipartUploadId!),
        unboundParts: await storage.listUploadedParts(
          unbound.attachment.storagePath,
          unbound.upload.multipartUploadId!
        ),
        boundRow: await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, boundId),
      }).toEqual({
        boundParts: null,
        unboundParts: null,
        boundRow: expect.objectContaining({ status: AttachmentUploadStatuses.ABANDONED, multipartUploadId: null }),
      })
    })

    test("a fail-swept multipart upload stays resumable and completes to a clean attachment", async () => {
      const service = createStorageService()
      const id = await reserveMultipart(service)
      const first = await signAndPut(service, id, [1, 3])
      await ageUploadRow(id, 5 * HOUR_MS)

      await service.sweepStaleUploads()
      const failed = await load(id)

      const resumed = await signAndPut(service, id, [2])
      const completed = await service.completeMultipartUpload(await load(id))

      expect({
        failedStatus: failed.upload.status,
        sameUploadId: failed.upload.multipartUploadId === new URL(first.parts[0].url).searchParams.get("uploadId"),
        resumedUploaded: resumed.uploaded,
        completed: completed.status,
        safety: (await AttachmentRepository.findById(pool, testWorkspaceId, id))?.safetyStatus,
      }).toEqual({
        failedStatus: AttachmentUploadStatuses.FAILED,
        sameUploadId: true,
        resumedUploaded: [
          { partNumber: 1, sizeBytes: 16 * MIB },
          { partNumber: 3, sizeBytes: MIB },
        ],
        completed: "created",
        safety: AttachmentSafetyStatuses.CLEAN,
      })
      await createTestStorage().delete(failed.attachment.storagePath)
    })

    test("should serve an HTML file sent in parts as a plain download and a video as a video", async () => {
      const service = createStorageService()
      const storage = createTestStorage()
      const servedAs = async (mimeType: string) => {
        const id = await reserveMultipart(service, { mimeType })
        await signAndPut(service, id, [1, 2, 3])
        const { attachment } = await load(id)
        await service.completeMultipartUpload(await load(id))
        const response = await fetch(await storage.getSignedDownloadUrl(attachment.storagePath), {
          headers: { Range: "bytes=0-0" },
        })
        await response.arrayBuffer()
        await storage.delete(attachment.storagePath)
        return response.headers.get("content-type")
      }

      expect({ html: await servedAs("text/html"), video: await servedAs("video/mp4") }).toEqual({
        html: "application/octet-stream",
        video: "video/mp4",
      })
    })

    test("should answer a retried completion with the settled attachment when it arrives inside the scan window", async () => {
      const service = createStorageService()
      const id = await reserveMultipart(service)
      const { attachment } = await load(id)
      await AttachmentUploadRepository.markUploaded(pool, testWorkspaceId, id)
      await pool.query(sql`
        UPDATE attachments SET safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN} WHERE id = ${id}
      `)
      const caller = { workspaceId: testWorkspaceId, attachmentId: id, uploadedBy: testUserId }

      const retriedComplete = service.completeMultipartReservation(caller)
      const retriedSign = service.claimReservedUpload({ ...caller, multipart: true })
      await new Promise((resolve) => setTimeout(resolve, 400))
      await pool.query(sql`
        UPDATE attachments SET safety_status = ${AttachmentSafetyStatuses.CLEAN} WHERE id = ${id}
      `)
      await AttachmentUploadRepository.deleteByAttachmentId(pool, testWorkspaceId, id)

      expect({ complete: await retriedComplete, sign: await retriedSign }).toEqual({
        complete: {
          status: "created",
          attachment: { ...attachment, safetyStatus: AttachmentSafetyStatuses.CLEAN },
        },
        sign: { status: "reservation_not_found" },
      })
    })

    test("should remove the assembled object when the attachment was deleted while it completed", async () => {
      const service = createStorageService()
      const storage = createTestStorage()
      const id = await reserveMultipart(service)
      await signAndPut(service, id, [1, 2, 3])
      const beforeDelete = await load(id)
      await service.deleteIfUnbound(testWorkspaceId, id)
      // The assemble that was in flight lands after the delete's own cleanup.
      await storage.putObject(beforeDelete.attachment.storagePath, Buffer.from("assembled"), "application/octet-stream")

      await expect(service.completeMultipartUpload(beforeDelete)).rejects.toThrow("No upload reservation found")

      expect(await storage.objectExists(beforeDelete.attachment.storagePath)).toBe(false)
    })
  })

  test("orphaned scan-window rows are dropped and a stuck pending_scan is quarantined (with a viewer event when bound)", async () => {
    const { service } = createService()
    const id = await reserveVia(service, { bindToMessage: true })
    await ageUploadRow(id, 5 * HOUR_MS, AttachmentUploadStatuses.UPLOADED)
    // Simulate a settle that crashed after entering the scan window.
    await pool.query(sql`
      UPDATE attachments SET safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN} WHERE id = ${id}
    `)

    await service.sweepStaleUploads()

    expect(await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, id)).toBeNull()
    const attachment = await AttachmentRepository.findById(pool, testWorkspaceId, id)
    expect(attachment?.safetyStatus).toBe(AttachmentSafetyStatuses.QUARANTINED)
    const events = await pool.query(sql`
      SELECT payload FROM outbox
      WHERE event_type = 'attachment:upload_status_changed' AND payload->>'attachmentId' = ${id}
    `)
    expect(events.rows[0]?.payload).toMatchObject({ uploadStatus: "failed", safetyStatus: "quarantined" })
  })

  test("transition matrix: every status × operation lands exactly where the state machine says", async () => {
    // The wedge-class bugs (a CAS that can never match) exist precisely when
    // no test enumerates the matrix. Rows: current status. Columns: operation.
    // Expected: resulting status, or "blocked" (CAS miss, row unchanged).
    const { service } = createService()
    const ops = {
      markUploading: (id: string) => AttachmentUploadRepository.markUploading(pool, testWorkspaceId, id),
      markUploaded: (id: string) => AttachmentUploadRepository.markUploaded(pool, testWorkspaceId, id),
      markFailed: (id: string) =>
        AttachmentUploadRepository.markFailed(pool, testWorkspaceId, id, { code: "test", message: null }),
    } as const

    const matrix: Array<{ from: string; op: keyof typeof ops; expect: string | "blocked" }> = [
      // reserved: everything may act on a fresh reservation
      { from: "reserved", op: "markUploading", expect: "uploading" },
      { from: "reserved", op: "markUploaded", expect: "uploaded" },
      { from: "reserved", op: "markFailed", expect: "failed" },
      // uploading: bytes in flight — retries restart, completion settles, failures mark
      { from: "uploading", op: "markUploading", expect: "uploading" },
      { from: "uploading", op: "markUploaded", expect: "uploaded" },
      { from: "uploading", op: "markFailed", expect: "failed" },
      // uploaded (scan window): a new byte-stream must NOT start under a
      // running scan (validateReservedUpload 409s), but the overwrite-recovery
      // path must be able to fail it
      { from: "uploaded", op: "markUploading", expect: "blocked" },
      // ...and a second completion CAS-misses — that miss is what routes a
      // duplicate completion to the settledDuplicate recovery path
      { from: "uploaded", op: "markUploaded", expect: "blocked" },
      { from: "uploaded", op: "markFailed", expect: "failed" },
      // failed: retryable
      { from: "failed", op: "markUploading", expect: "uploading" },
      { from: "failed", op: "markUploaded", expect: "uploaded" },
      { from: "failed", op: "markFailed", expect: "blocked" },
      // abandoned: a late resume may still heal a bound attachment
      { from: "abandoned", op: "markUploading", expect: "uploading" },
      { from: "abandoned", op: "markUploaded", expect: "uploaded" },
      { from: "abandoned", op: "markFailed", expect: "blocked" },
    ]

    for (const { from, op, expect: expected } of matrix) {
      const id = await reserveVia(service)
      if (from !== "reserved") await ageUploadRow(id, 0, from)
      const result = await ops[op](id)
      const row = await AttachmentUploadRepository.findByAttachmentId(pool, testWorkspaceId, id)
      const outcome = { from, op, result: result === null ? "blocked" : row?.status }
      expect(outcome).toEqual({ from, op, result: expected === "blocked" ? "blocked" : expected })
    }
  })

  test("the boot-time stale-scan recovery skips reserved uploads (their created_at is reservation time)", async () => {
    const { service } = createService()
    const reservedId = await reserveVia(service)
    // A reservation made hours ago whose bytes just arrived: pending_scan with
    // an old created_at, tracking row still present (scan in progress).
    await pool.query(sql`
      UPDATE attachments
      SET safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN},
          created_at = NOW() - make_interval(hours => 6)
      WHERE id = ${reservedId}
    `)
    await ageUploadRow(reservedId, 0, AttachmentUploadStatuses.UPLOADED)

    await service.recoverStalePendingScans()

    const attachment = await AttachmentRepository.findById(pool, testWorkspaceId, reservedId)
    expect(attachment?.safetyStatus).toBe(AttachmentSafetyStatuses.PENDING_SCAN)
  })
})
