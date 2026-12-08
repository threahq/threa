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
