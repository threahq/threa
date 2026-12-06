import { afterEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run } from "../cli"
import { fetchByPath, jsonResponse, TEST_CONFIG } from "../test-support"
import { resolveDownloadTarget, saveDownload } from "./attachments"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

const TS_RE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/

const USERS = { data: [{ id: "usr_k", name: "Kris", slug: "kris", email: "k@x.io", role: "admin" }] }
const STREAMS: Record<string, unknown> = {
  stream_root: { id: "stream_root", type: "channel", displayName: "engineering" },
  stream_thread: { id: "stream_thread", type: "thread", displayName: "deploy plan", rootStreamId: "stream_root" },
}

function workspaceFetch(overrides: (path: string) => Response | undefined): typeof fetch {
  return fetchByPath((path) => {
    const custom = overrides(path)
    if (custom) return custom
    if (path.endsWith("/users")) return jsonResponse(200, USERS)
    const streamId = path.split("/").pop()!
    if (path.includes("/streams/") && STREAMS[streamId]) return jsonResponse(200, { data: STREAMS[streamId] })
    return jsonResponse(404, { error: "unexpected", code: "NOT_FOUND" })
  })
}

test("search --what messages renders timestamp, stream scope, author, and a content snippet", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/messages/search")
        ? jsonResponse(200, {
            data: [
              {
                id: "msg_1",
                streamId: "stream_thread",
                authorId: "usr_k",
                authorType: "user",
                content: "WebSocket   error\nacross lines",
                createdAt: "2026-07-19T12:02:00.000Z",
                rank: 0.9,
              },
            ],
          })
        : undefined
    )
  )

  const result = await run(["search", "ws error", "--what", "messages"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const [header, body] = result.stdout.split("\n")
  expect(header).toContain("msg_1")
  expect(header).toMatch(TS_RE)
  expect(header).toContain("engineering › deploy plan")
  expect(header).toContain("Kris")
  expect(body).toBe("  WebSocket error across lines")
})

const ARCHIVED_CHANNEL = { id: "stream_old", type: "channel", displayName: "vendor-migration", archived: true }
const ARCHIVED_CONVERSATION = {
  id: "conv_old",
  streamId: "stream_thread",
  rootStreamId: "stream_root",
  status: "resolved",
  participantIds: [],
  archived: true,
}

test("streams list marks archived rows and leaves live rows unmarked", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/streams")
        ? jsonResponse(200, { data: [STREAMS.stream_root, ARCHIVED_CHANNEL], hasMore: false, cursor: null })
        : undefined
    )
  )

  const result = await run(["streams", "list", "--archived"], { config: TEST_CONFIG })

  expect(result.stdout.trimEnd().split("\n")).toEqual([
    "stream_root  channel  engineering",
    "stream_old  channel  vendor-migration  [archived]",
  ])
})

test("streams read marks an archived stream in its header", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) => {
      if (path.endsWith("/streams/stream_old")) return jsonResponse(200, { data: ARCHIVED_CHANNEL })
      if (path.endsWith("/streams/stream_old/messages")) return jsonResponse(200, { data: [], hasMore: false })
      return undefined
    })
  )

  const result = await run(["streams", "read", "stream_old"], { config: TEST_CONFIG })

  expect(result.stdout.split("\n")[0]).toBe("stream: stream_old  vendor-migration  [archived]")
})

test("streams unarchive reports a stream an archived ancestor still seals", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/streams/stream_thread/unarchive")
        ? jsonResponse(200, { data: { ...(STREAMS.stream_thread as object), archived: true } })
        : undefined
    )
  )

  const result = await run(["streams", "unarchive", "stream_thread"], { config: TEST_CONFIG })

  expect(result.stdout.trimEnd()).toBe("stream_thread  deploy plan  sealed by an archived ancestor")
})

test("conversations list and read mark a conversation in an archived stream", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) => {
      if (path.endsWith("/conversations")) {
        return jsonResponse(200, { data: [ARCHIVED_CONVERSATION], hasMore: false, cursor: null })
      }
      if (path.endsWith("/conversations/conv_old")) return jsonResponse(200, { data: ARCHIVED_CONVERSATION })
      if (path.endsWith("/conversations/conv_old/messages")) return jsonResponse(200, { data: [], hasMore: false })
      return undefined
    })
  )

  const listed = await run(["conversations", "list", "--archived"], { config: TEST_CONFIG })
  const read = await run(["conversations", "read", "conv_old"], { config: TEST_CONFIG })

  expect({ listed: listed.stdout.split("\n")[0], read: read.stdout.split("\n")[0] }).toEqual({
    listed: "conv_old  resolved  engineering › deploy plan  [archived]",
    read: "conv_old  resolved  engineering › deploy plan  [archived]",
  })
})

test("conversations list renders status, message count, activity time, and stream scope", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/conversations")
        ? jsonResponse(200, {
            data: [
              {
                id: "conv_1",
                streamId: "stream_thread",
                rootStreamId: "stream_root",
                status: "active",
                messageCount: 12,
                topicSummary: "Deploy ordering",
                lastActivityAt: "2026-07-19T12:02:00.000Z",
                participantIds: [],
              },
            ],
            hasMore: false,
            cursor: null,
          })
        : undefined
    )
  )

  const result = await run(["conversations", "list"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const [header, body] = result.stdout.split("\n")
  expect(header).toContain("conv_1")
  expect(header).toContain("active")
  expect(header).toContain("12 msgs")
  expect(header).toMatch(TS_RE)
  expect(header).toContain("engineering › deploy plan")
  expect(body).toBe("  Deploy ordering")
})

test("memos list browses via a query-less memo search and renders scope + title", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/memos/search")
        ? jsonResponse(200, {
            data: [
              {
                memo: {
                  id: "memo_1",
                  title: "Deploy order",
                  abstract: "Regions before control plane.",
                  knowledgeType: "procedure",
                  createdAt: "2026-07-19T12:02:00.000Z",
                  latestSourceAt: "2026-07-18T09:00:00.000Z",
                },
                distance: 0,
                sourceStream: { id: "stream_thread", type: "thread", name: "deploy plan" },
                rootStream: { id: "stream_root", type: "channel", name: "engineering" },
              },
            ],
          })
        : undefined
    )
  )

  const result = await run(["memos", "list", "--limit", "5"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const searchCall = fetchSpy.mock.calls.find((c) => String(c[0]).endsWith("/memos/search"))!
  const body = JSON.parse(String((searchCall[1] as RequestInit).body)) as Record<string, unknown>
  expect(body.query).toBeUndefined()
  expect(body.limit).toBe(5)
  const [header, abstract] = result.stdout.split("\n")
  expect(header).toContain("memo_1")
  expect(header).toContain("procedure")
  expect(header).toMatch(TS_RE)
  expect(header).toContain("engineering › deploy plan")
  expect(abstract).toBe("  Deploy order — Regions before control plane.")
})

test("memo results show the source time, never the capture time, and nothing when it is unknown", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/memos/search")
        ? jsonResponse(200, {
            data: [
              {
                memo: {
                  id: "memo_1",
                  title: "Deploy order",
                  abstract: "Regions first.",
                  knowledgeType: "procedure",
                  createdAt: "2026-07-19T12:02:00.000Z",
                  latestSourceAt: null,
                },
                distance: 0,
                sourceStream: null,
                rootStream: null,
              },
            ],
          })
        : undefined
    )
  )

  const result = await run(["memos", "list"], { config: TEST_CONFIG })

  expect(result.stdout.split("\n")[0]).not.toMatch(TS_RE)
})

test("memos recall posts the message and renders recalled memos", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/memos/recall")
        ? jsonResponse(200, {
            data: [
              {
                id: "memo_1",
                title: "Deploy order",
                abstract: "Regions before control plane.",
                knowledgeType: "procedure",
                sourceMessageIds: ["msg_1"],
                createdAt: "2026-07-19T12:02:00.000Z",
                earliestSourceAt: "2026-07-17T08:00:00.000Z",
                latestSourceAt: "2026-07-18T09:00:00.000Z",
                score: 0.9,
              },
            ],
            outcome: "recalled",
          })
        : undefined
    )
  )

  const result = await run(["memos", "recall", "how", "do", "we", "deploy?"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const recallCall = fetchSpy.mock.calls.find((c) => String(c[0]).endsWith("/memos/recall"))!
  expect(JSON.parse(String((recallCall[1] as RequestInit).body))).toEqual({ query: "how do we deploy?" })
  const [header, abstract] = result.stdout.split("\n")
  expect(header).toContain("memo_1")
  expect(header).toContain("procedure")
  expect(header).toMatch(TS_RE)
  expect(abstract).toBe("  Deploy order — Regions before control plane.")
})

test("memos recall tells nothing-relevant apart from recall that could not judge", async () => {
  for (const [outcome, expected] of [
    ["nothing_relevant", "(nothing relevant)"],
    ["timeout", "(recall timeout; try `threa search --what memos`)"],
  ]) {
    fetchSpy.mockImplementation(
      workspaceFetch((path) => (path.endsWith("/memos/recall") ? jsonResponse(200, { data: [], outcome }) : undefined))
    )
    const result = await run(["memos", "recall", "anything"], { config: TEST_CONFIG })
    expect({ exitCode: result.exitCode, stdout: result.stdout.trim() }).toEqual({ exitCode: 0, stdout: expected })
  }
})

test("attachments list browses query-less and renders filename, mime, and stream", async () => {
  fetchSpy.mockImplementation(
    workspaceFetch((path) =>
      path.endsWith("/attachments/search")
        ? jsonResponse(200, {
            data: [
              {
                id: "att_1",
                filename: "report.pdf",
                mimeType: "application/pdf",
                contentType: "document",
                summary: "Q2 numbers",
                streamId: "stream_root",
                createdAt: "2026-07-19T12:02:00.000Z",
              },
            ],
          })
        : undefined
    )
  )

  const result = await run(["attachments", "list", "--stream", "stream_root"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const searchCall = fetchSpy.mock.calls.find((c) => String(c[0]).endsWith("/attachments/search"))!
  const body = JSON.parse(String((searchCall[1] as RequestInit).body)) as Record<string, unknown>
  expect(body.query).toBeUndefined()
  expect(body.streams).toEqual(["stream_root"])
  const [header, summary] = result.stdout.split("\n")
  expect(header).toContain("att_1")
  expect(header).toContain("report.pdf")
  expect(header).toContain("application/pdf")
  expect(header).toContain("engineering")
  expect(summary).toBe("  Q2 numbers")
})

test("attachments download streams the content route's bytes under the attachment's filename", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threa-dl-"))
  fetchSpy.mockImplementation(
    fetchByPath((path) => {
      if (path.endsWith("/attachments/att_1"))
        return jsonResponse(200, { data: { id: "att_1", filename: "notes.txt" } })
      if (path.endsWith("/attachments/att_1/content")) return new Response("hello bytes")
      return jsonResponse(404, { error: "unexpected", code: "NOT_FOUND" })
    })
  )

  const result = await run(["attachments", "download", "att_1", dir], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain(`downloaded att_1 → ${join(dir, "notes.txt")}`)
  expect(await Bun.file(join(dir, "notes.txt")).text()).toBe("hello bytes")
})

const OVER_SINGLE_REQUEST = 100 * 1024 * 1024 + 1

function largeAttachmentApi(storage: () => Response | Promise<Response>, requested: string[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    requested.push(`${url.host}${url.pathname}`)
    if (url.host === "storage.test") return storage()
    if (url.pathname.endsWith("/attachments/att_big"))
      return jsonResponse(200, { data: { id: "att_big", filename: "talk.mp4", sizeBytes: OVER_SINGLE_REQUEST } })
    if (url.pathname.endsWith("/attachments/att_big/url"))
      return jsonResponse(200, {
        data: { url: "https://storage.test/talk.mp4?X-Amz-Signature=secret", expiresIn: 900 },
      })
    return jsonResponse(404, { error: "unexpected", code: "NOT_FOUND" })
  }) as unknown as typeof fetch
}

test("should download a file over 100 MB from its signed storage link, not the content route", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threa-dl-big-"))
  const requested: string[] = []
  fetchSpy.mockImplementation(largeAttachmentApi(() => new Response("storage bytes"), requested))

  const result = await run(["attachments", "download", "att_big", dir], { config: TEST_CONFIG })

  expect({
    exitCode: result.exitCode,
    saved: await Bun.file(join(dir, "talk.mp4")).text(),
    contentRouteCalls: requested.filter((entry) => entry.endsWith("/content")),
    storageCalls: requested.filter((entry) => entry.startsWith("storage.test")),
  }).toEqual({ exitCode: 0, saved: "storage bytes", contentRouteCalls: [], storageCalls: ["storage.test/talk.mp4"] })
})

test("should fail without printing the signed link when storage refuses or is unreachable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "threa-dl-big-fail-"))
  fetchSpy.mockImplementation(largeAttachmentApi(() => new Response("expired", { status: 403 }), []))
  const refused = await run(["attachments", "download", "att_big", dir], { config: TEST_CONFIG })
  fetchSpy.mockImplementation(
    largeAttachmentApi(() => {
      throw new TypeError("fetch failed: https://storage.test/talk.mp4?X-Amz-Signature=secret")
    }, [])
  )
  const unreachable = await run(["attachments", "download", "att_big", dir], { config: TEST_CONFIG })

  expect({
    exitCodes: [refused.exitCode, unreachable.exitCode].map((code) => code !== 0),
    refused: refused.stderr.includes("storage answered 403 for att_big"),
    unreachable: unreachable.stderr.includes("could not reach storage for att_big"),
    leaked: [refused, unreachable].some((r) => `${r.stdout}${r.stderr}`.includes("X-Amz-Signature")),
    saved: existsSync(join(dir, "talk.mp4")),
  }).toEqual({ exitCodes: [true, true], refused: true, unreachable: true, leaked: false, saved: false })
})

test("attachments download fails with the API error when the content route refuses", async () => {
  fetchSpy.mockImplementation(
    fetchByPath((path) =>
      path.endsWith("/content")
        ? jsonResponse(404, { error: "Attachment not found", code: "NOT_FOUND" })
        : jsonResponse(200, { data: { id: "att_1", filename: "notes.txt" } })
    )
  )

  const result = await run(["attachments", "download", "att_1"], { config: TEST_CONFIG })

  expect(result.exitCode).not.toBe(0)
  expect(result.stderr).toContain("Attachment not found")
})

test("attachments upload posts the file as multipart with a type guessed from the extension", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "threa-ul-")), "out.csv")
  writeFileSync(path, "x,y\n1,2\n")
  let sent: { path: string; file: File } | undefined
  fetchSpy.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    sent = { path: new URL(String(input)).pathname, file: (init!.body as FormData).get("file") as File }
    return jsonResponse(201, { data: { id: "att_2", filename: "out.csv", sizeBytes: 8 } })
  }) as unknown as typeof fetch)

  const result = await run(["attachments", "upload", path], { config: TEST_CONFIG })

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.trim(),
    path: sent?.path,
    name: sent?.file.name,
    type: sent?.file.type,
    body: await sent?.file.text(),
  }).toEqual({
    exitCode: 0,
    stdout: "uploaded out.csv → att_2 (8 bytes)",
    path: "/api/v1/workspaces/ws_1/attachments",
    name: "out.csv",
    type: "text/csv",
    body: "x,y\n1,2\n",
  })
})

test("should upload a file over 100 MiB in parts and print the same output shape", async () => {
  const sizeBytes = 101 * 1024 * 1024
  const path = join(mkdtempSync(join(tmpdir(), "threa-ul-large-")), "big.bin")
  writeFileSync(path, "")
  truncateSync(path, sizeBytes)
  const paths: string[] = []
  fetchSpy.mockImplementation(
    fetchByPath((path) => {
      paths.push(path)
      if (path.endsWith("/attachments/uploads")) {
        return jsonResponse(201, {
          data: { attachment: { id: "att_big" }, partSizeBytes: 64 * 1024 * 1024, partCount: 2 },
        })
      }
      if (path.endsWith("/attachments/att_big/parts")) {
        return jsonResponse(200, {
          data: {
            parts: [],
            uploaded: [
              { partNumber: 1, sizeBytes: 64 * 1024 * 1024 },
              { partNumber: 2, sizeBytes: sizeBytes - 64 * 1024 * 1024 },
            ],
            expiresIn: 3600,
          },
        })
      }
      return jsonResponse(201, { data: { id: "att_big", filename: "big.bin", sizeBytes } })
    })
  )

  const result = await run(["attachments", "upload", path], { config: TEST_CONFIG })

  expect({ exitCode: result.exitCode, stdout: result.stdout.trim(), paths }).toEqual({
    exitCode: 0,
    stdout: `uploaded big.bin → att_big (${sizeBytes} bytes)`,
    paths: [
      "/api/v1/workspaces/ws_1/attachments/uploads",
      "/api/v1/workspaces/ws_1/attachments/att_big/parts",
      "/api/v1/workspaces/ws_1/attachments/att_big/complete",
    ],
  })
})

test("should report a rejected large upload through the CLI error contract", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "threa-ul-large-")), "big.bin")
  writeFileSync(path, "")
  truncateSync(path, 101 * 1024 * 1024)
  fetchSpy.mockImplementation(
    fetchByPath(() =>
      jsonResponse(400, {
        error: "File too large",
        code: "ATTACHMENT_TOO_LARGE",
        details: { maxSizeBytes: 100 * 1024 * 1024 },
      })
    )
  )

  const result = await run(["attachments", "upload", path], { config: TEST_CONFIG })

  expect({ exitCode: result.exitCode, stderr: JSON.parse(result.stderr) }).toEqual({
    exitCode: 1,
    stderr: {
      code: "ATTACHMENT_TOO_LARGE",
      message: "Over the 100 MB limit",
      details: { maxSizeBytes: 100 * 1024 * 1024 },
    },
  })
})

test("saveDownload fails and removes the partial file when the body stalls", async () => {
  const target = join(mkdtempSync(join(tmpdir(), "threa-dl-stall-")), "stalled.bin")
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("partial"))
    },
  })

  const error = await saveDownload(body, target, 20).catch((err: Error) => err)

  expect({ message: (error as Error).message, exists: existsSync(target) }).toEqual({
    message: "download stalled: no bytes for 20ms",
    exists: false,
  })
})

test("resolveDownloadTarget picks Chrome-style ` (n)` names on conflict, but honors explicit file paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "threa-dl-conflict-"))
  writeFileSync(join(dir, "report.pdf"), "existing")
  writeFileSync(join(dir, "report (1).pdf"), "existing too")

  expect(resolveDownloadTarget(dir, "report.pdf")).toBe(join(dir, "report (2).pdf"))
  expect(resolveDownloadTarget(join(dir, "report.pdf"), "ignored.pdf")).toBe(join(dir, "report.pdf"))
  expect(resolveDownloadTarget(join(dir, "fresh.pdf"), "ignored.pdf")).toBe(join(dir, "fresh.pdf"))
})

test("skill print writes the skill markdown to stdout", async () => {
  const result = await run(["skill", "print"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("threa")
  expect(result.stdout.length).toBeGreaterThan(500)
  expect(fetchSpy).not.toHaveBeenCalled()
})
