import type { MemoryConfig } from "./config"

const WORKSPACE_ID = "ws_mem"
const API_KEY = "mem_pk_synthetic"

export const FAKE_SEARCH_RESULT = {
  memo: {
    id: "memo_1",
    title: "Launch moves to March",
    abstract: "The synthetic launch moves to the second week of March.",
    knowledgeType: "decision",
    status: "active",
    sourceMessageIds: ["msg_1"],
    latestSourceAt: "2026-03-02T09:00:00.000Z",
  },
  distance: 0.1,
  sourceStream: { id: "stream_1", type: "channel", name: "general" },
  rootStream: { id: "stream_1", type: "channel", name: "general" },
}

export const FAKE_PERMALINK = "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000010000000"

export const FAKE_DETAIL = {
  ...FAKE_SEARCH_RESULT,
  sourceMessages: [
    {
      id: "msg_1",
      streamId: "stream_1",
      streamName: "general",
      authorId: "usr_ada",
      authorType: "user",
      authorName: "Synthetic Ada",
      content: "Synthetic launch moves to the second week of March",
      createdAt: "2026-03-02T09:00:00.000Z",
      permalink: FAKE_PERMALINK,
    },
    {
      id: "msg_2",
      streamId: "stream_1",
      streamName: "general",
      authorId: "usr_bea",
      authorType: "user",
      authorName: "Synthetic Bea",
      content: "Agreed",
      createdAt: "2026-03-02T09:01:00.000Z",
      permalink: null,
    },
  ],
  successorMemoId: null,
  capturedByPersonaName: null,
}

export const FAKE_SUPERSEDED_DETAIL = {
  ...FAKE_DETAIL,
  memo: { ...FAKE_SEARCH_RESULT.memo, id: "memo_0", title: "Launch in February", status: "superseded" },
  sourceMessages: [],
  successorMemoId: "memo_1",
}

/** Several times a pipe's 64 KiB buffer, so a bin that exits before stdout drains truncates it. */
export const FAKE_LARGE_DETAIL = {
  ...FAKE_DETAIL,
  sourceMessages: [{ ...FAKE_DETAIL.sourceMessages[0], content: "synthetic ".repeat(40_000) }],
}

export const FAKE_RECALL = {
  data: [
    {
      id: "memo_1",
      title: FAKE_SEARCH_RESULT.memo.title,
      abstract: FAKE_SEARCH_RESULT.memo.abstract,
      knowledgeType: "decision",
      sourceMessageIds: ["msg_1"],
      createdAt: "2026-03-02T10:00:00.000Z",
      earliestSourceAt: "2026-03-02T09:00:00.000Z",
      latestSourceAt: "2026-03-02T09:00:00.000Z",
      score: 0.9,
    },
  ],
  outcome: "recalled",
}

export interface FakeMemoryService {
  config: MemoryConfig
  /** Every request the fake answered, with its parsed JSON body. */
  requests: Array<{ method: string; path: string; body: unknown }>
  stop: () => Promise<void>
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status })
}

/** A `Bun.serve` stand-in for the memory service's query routes, answering only its own key and workspace. */
export function startFakeMemoryService(): FakeMemoryService {
  const requests: FakeMemoryService["requests"] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname
      const body = req.method === "POST" ? await req.json() : undefined
      requests.push({ method: req.method, path, body })
      if (req.headers.get("authorization") !== `Bearer ${API_KEY}`) {
        return json(401, { error: "Invalid API key", code: "UNAUTHORIZED" })
      }
      const prefix = `/api/v1/workspaces/${WORKSPACE_ID}`
      if (!path.startsWith(prefix)) return json(403, { error: "Wrong workspace", code: "FORBIDDEN" })
      const route = `${req.method} ${path.slice(prefix.length)}`
      if (route === "GET /me")
        return json(200, { data: { kind: "user", workspaceId: WORKSPACE_ID, userId: "usr_ada" } })
      if (route === "POST /memos/search") return json(200, { data: [FAKE_SEARCH_RESULT] })
      if (route === "POST /memos/recall") return json(200, FAKE_RECALL)
      if (route === "GET /memos/memo_1") return json(200, { data: FAKE_DETAIL })
      if (route === "GET /memos/memo_0") return json(200, { data: FAKE_SUPERSEDED_DETAIL })
      if (route === "GET /memos/memo_large") return json(200, { data: FAKE_LARGE_DETAIL })
      if (route === "GET /memos/memo_unavailable") return new Response("upstream down", { status: 502 })
      return json(404, { error: "Memo not found", code: "NOT_FOUND" })
    },
  })
  return {
    config: { baseUrl: `http://127.0.0.1:${server.port}`, apiKey: API_KEY, workspaceId: WORKSPACE_ID },
    requests,
    stop: () => server.stop(true),
  }
}
