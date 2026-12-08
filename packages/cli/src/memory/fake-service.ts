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
    ownerUserId: null as string | null,
    dueAt: null as string | null,
  },
  distance: 0.1,
  sourceStream: { id: "stream_1", type: "channel", name: "general" },
  rootStream: { id: "stream_1", type: "channel", name: "general" },
  owner: null as { id: string; name: string } | null,
}

const ADA_OWNER = { id: "usr_ada", name: "Synthetic Ada" }

/** An action item owed by `usr_ada`, the fake's key holder; search answers with it when asked for her items. */
export const FAKE_OWED_RESULT = {
  ...FAKE_SEARCH_RESULT,
  memo: {
    ...FAKE_SEARCH_RESULT.memo,
    id: "memo_owed",
    title: "Ada sends the launch brief",
    abstract: "Synthetic Ada sends the launch brief to the partners.",
    knowledgeType: "action_item",
    ownerUserId: "usr_ada",
    dueAt: "2026-03-13T22:59:59.000Z",
  },
  owner: ADA_OWNER,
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

export const FAKE_OWED_DETAIL = {
  ...FAKE_DETAIL,
  ...FAKE_OWED_RESULT,
  sourceMessages: FAKE_DETAIL.sourceMessages.filter((message) => message.authorId !== ADA_OWNER.id),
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
      ownerUserId: null,
      dueAt: null,
      owner: null,
      createdAt: "2026-03-02T10:00:00.000Z",
      earliestSourceAt: "2026-03-02T09:00:00.000Z",
      latestSourceAt: "2026-03-02T09:00:00.000Z",
      score: 0.9,
    },
    {
      id: FAKE_OWED_RESULT.memo.id,
      title: FAKE_OWED_RESULT.memo.title,
      abstract: FAKE_OWED_RESULT.memo.abstract,
      knowledgeType: "action_item",
      sourceMessageIds: ["msg_1"],
      ownerUserId: FAKE_OWED_RESULT.memo.ownerUserId,
      dueAt: FAKE_OWED_RESULT.memo.dueAt,
      owner: ADA_OWNER,
      createdAt: "2026-03-02T10:00:00.000Z",
      earliestSourceAt: "2026-03-02T09:00:00.000Z",
      latestSourceAt: "2026-03-02T09:00:00.000Z",
      score: 0.8,
    },
  ],
  outcome: "recalled",
}

const GENERAL = { id: "stream_1", type: "channel", name: "general" }

const FAKE_CHANNEL_HIT = {
  id: "msg_1",
  streamId: GENERAL.id,
  sequence: "1",
  content: "Synthetic launch moves to the second week of March",
  authorId: "usr_ada",
  authorType: "user",
  replyCount: 1,
  metadata: {},
  createdAt: "2026-03-02T09:00:00.000Z",
  rank: 0.032,
  permalink: FAKE_PERMALINK as string | null,
  authorName: "Synthetic Ada" as string | null,
  stream: GENERAL,
  rootStream: null as typeof GENERAL | null,
}

/** A thread reply: the thread has no name, the channel it hangs under does; the source gave it no link. */
const FAKE_THREAD_HIT = {
  ...FAKE_CHANNEL_HIT,
  id: "msg_3",
  streamId: "stream_thread",
  replyCount: 0,
  content: "Partners hear about the move first",
  authorId: "usr_bea",
  createdAt: "2026-03-02T09:05:00.000Z",
  rank: 0.016,
  permalink: null,
  authorName: "Synthetic Bea",
  stream: { id: "stream_thread", type: "thread", name: null },
  rootStream: GENERAL,
}

/** The service's `POST /search` answer: two ranked hits, the channel one inside a conversation, and one memo. */
export const FAKE_MESSAGE_SEARCH = {
  results: [FAKE_CHANNEL_HIT, FAKE_THREAD_HIT],
  clusters: [
    {
      conversation: {
        id: "conv_1",
        streamId: GENERAL.id,
        topicSummary: "Launch date",
        summary: "The team moves the synthetic launch to March.",
        status: "active",
        messageCount: 2,
        participantIds: ["usr_ada", "usr_bea"],
        firstMessageId: "msg_1",
        firstMessageAt: "2026-03-02T09:00:00.000Z",
        lastMessageAt: "2026-03-02T09:01:00.000Z",
      },
      streamId: GENERAL.id,
      matchedVia: ["message", "memory"],
      hits: [FAKE_CHANNEL_HIT],
      memoIds: [FAKE_SEARCH_RESULT.memo.id],
      score: 0.048,
    },
    {
      conversation: null,
      streamId: "stream_thread",
      matchedVia: ["message"],
      hits: [FAKE_THREAD_HIT],
      memoIds: [],
      score: 0.016,
    },
  ],
  memos: [FAKE_SEARCH_RESULT],
  refine: null as { applied: boolean; note: string | null } | null,
  semantic: "applied",
}

/** The answer when the budget ran out before the query was embedded and the refine call failed; asked for with query "spent". */
export const FAKE_KEYWORD_ONLY_SEARCH = {
  ...FAKE_MESSAGE_SEARCH,
  refine: { applied: false, note: null },
  semantic: "ai_budget_spent",
}

const FAKE_CONVERSATION = {
  id: "conv_1",
  streamId: GENERAL.id,
  stream: GENERAL,
  rootStream: null as typeof GENERAL | null,
  topicSummary: "Launch date",
  summary: "The team moves the synthetic launch to March." as string | null,
  status: "active",
  participantIds: ["usr_ada", "usr_bea"],
  messageCount: 2,
  lastActivityAt: "2026-03-02T09:01:00.000Z",
  createdAt: "2026-03-02T09:00:00.000Z",
}

/** A conversation in a thread, with no summary yet. */
const FAKE_THREAD_CONVERSATION = {
  ...FAKE_CONVERSATION,
  id: "conv_2",
  streamId: "stream_thread",
  stream: { id: "stream_thread", type: "thread", name: null },
  rootStream: GENERAL,
  topicSummary: "Partners first",
  summary: null,
  participantIds: ["usr_bea"],
  messageCount: 1,
  lastActivityAt: "2026-03-02T09:05:00.000Z",
}

/** The service's first page of `GET /conversations`: two conversations and the cursor to the next page. */
export const FAKE_CONVERSATIONS = {
  data: [FAKE_THREAD_CONVERSATION, FAKE_CONVERSATION],
  hasMore: true,
  cursor: "cursor_page_2",
}

/** `GET /conversations/conv_1`: two of its messages, the second ingested without a link. */
export const FAKE_CONVERSATION_DETAIL = {
  ...FAKE_CONVERSATION,
  messageCount: 3,
  messages: FAKE_DETAIL.sourceMessages.map(({ streamName: _streamName, ...message }) => message),
  hasMoreMessages: true,
}

export const FAKE_USER_CODE = "BCDF-GHJK"

const fakeChannel = (id: string, name: string | null, fields: Record<string, unknown> = {}) => ({
  id,
  kind: "channel",
  name,
  visibility: "public",
  external: false,
  memoryMode: "auto",
  memberNames: [],
  ...fields,
})

/** Two channels share the name "launch", for the ambiguous-name case; one is named like another's id. */
export const FAKE_CHANNELS = [
  fakeChannel("stream_general", "general"),
  fakeChannel("stream_partners", "partners", { visibility: "private", external: true, memoryMode: "off" }),
  fakeChannel("stream_launch_a", "launch"),
  fakeChannel("stream_launch_b", "launch", { memoryMode: "off" }),
  fakeChannel("stream_dm", null, { kind: "dm", visibility: "private", memberNames: ["Synthetic Bea"] }),
  fakeChannel("stream_lookalike", "stream_general"),
]

export interface FakeMemoryService {
  config: MemoryConfig
  /** Every request the fake answered, with its path and query string and its parsed JSON or form body. */
  requests: Array<{ method: string; path: string; body: unknown; threaVersion?: string }>
  /** Fields merged over the device authorization response; an `undefined` value drops the field. */
  authorizationOverrides: Record<string, unknown>
  /** Answers to successive device-token polls, in order; the last one repeats. */
  tokenScript: Array<{ status: number; body: unknown }>
  /** The bearer of each `DELETE …/keys/current`, which the fake answers 204 for any personal key. */
  revokedKeys: string[]
  /** The token response that signs in as `usr_ada` with the fake's key; `baseUrl` defaults to the fake's own. */
  tokenGrant: (baseUrl?: string) => { status: number; body: unknown }
  stop: () => Promise<void>
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status })
}

async function readBody(req: Request): Promise<unknown> {
  if (req.method !== "POST" && req.method !== "PATCH") return undefined
  if (req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(await req.text()))
  }
  return req.json()
}

/**
 * A `Bun.serve` stand-in for the memory service's query and channel routes, answering only its own key and workspace, and for
 * its two device-grant routes, whose token answers the test scripts.
 */
export function startFakeMemoryService(): FakeMemoryService {
  const requests: FakeMemoryService["requests"] = []
  const tokenScript: FakeMemoryService["tokenScript"] = []
  const revokedKeys: string[] = []
  const authorizationOverrides: FakeMemoryService["authorizationOverrides"] = {}
  let tokenPolls = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      const path = url.pathname
      const body = await readBody(req)
      const threaVersion = req.headers.get("threa-version")
      requests.push({ method: req.method, path: path + url.search, body, ...(threaVersion ? { threaVersion } : {}) })
      if (req.method === "POST" && path === "/api/oauth/device_authorization") {
        const verificationUri = `${url.origin}/connect`
        return json(200, {
          device_code: "synthetic-device-code-0123456789",
          user_code: FAKE_USER_CODE,
          verification_uri: verificationUri,
          verification_uri_complete: `${verificationUri}?code=${FAKE_USER_CODE}`,
          expires_in: 900,
          interval: 3,
          ...authorizationOverrides,
        })
      }
      if (req.method === "POST" && path === "/api/oauth/token") {
        const answer = tokenScript[Math.min(tokenPolls++, tokenScript.length - 1)]
        return answer ? json(answer.status, answer.body) : json(400, { error: "authorization_pending" })
      }
      const bearer = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? ""
      if (req.method === "DELETE" && path === `/api/v1/workspaces/${WORKSPACE_ID}/keys/current`) {
        if (!bearer.startsWith("mem_pk_")) return json(401, { error: "Invalid API key", code: "UNAUTHORIZED" })
        revokedKeys.push(bearer)
        return new Response(null, { status: 204 })
      }
      if (bearer !== API_KEY) {
        return json(401, { error: "Invalid API key", code: "UNAUTHORIZED" })
      }
      const prefix = `/api/v1/workspaces/${WORKSPACE_ID}`
      if (!path.startsWith(prefix)) return json(403, { error: "Wrong workspace", code: "FORBIDDEN" })
      const route = `${req.method} ${path.slice(prefix.length)}`
      if (route === "GET /me")
        return json(200, { data: { kind: "user", workspaceId: WORKSPACE_ID, userId: "usr_ada" } })
      if (route === "POST /memos/search") {
        const owned = (body as { ownerUserId?: string }).ownerUserId === "usr_ada"
        return json(200, { data: [owned ? FAKE_OWED_RESULT : FAKE_SEARCH_RESULT] })
      }
      if (route === "POST /memos/recall") return json(200, FAKE_RECALL)
      if (route === "POST /search") {
        const spent = (body as { query?: string }).query === "spent"
        return json(200, spent ? FAKE_KEYWORD_ONLY_SEARCH : FAKE_MESSAGE_SEARCH)
      }
      if (route === "GET /memos/memo_1") return json(200, { data: FAKE_DETAIL })
      if (route === "GET /memos/memo_owed") return json(200, { data: FAKE_OWED_DETAIL })
      if (route === "GET /memos/memo_0") return json(200, { data: FAKE_SUPERSEDED_DETAIL })
      if (route === "GET /memos/memo_large") return json(200, { data: FAKE_LARGE_DETAIL })
      if (route === "GET /memos/memo_unavailable") return new Response("upstream down", { status: 502 })
      if (route === "GET /conversations") return json(200, FAKE_CONVERSATIONS)
      if (route === "GET /conversations/conv_1") return json(200, { data: FAKE_CONVERSATION_DETAIL })
      if (route.startsWith("GET /conversations/")) {
        return json(404, { error: "Conversation not found", code: "NOT_FOUND" })
      }
      if (route === "GET /channels") return json(200, { data: FAKE_CHANNELS })
      const patched = FAKE_CHANNELS.find((channel) => route === `PATCH /channels/${channel.id}`)
      if (patched) return json(200, { data: { ...patched, ...(body as object) } })
      return json(404, { error: "Memo not found", code: "NOT_FOUND" })
    },
  })
  const baseUrl = `http://127.0.0.1:${server.port}`
  return {
    config: { baseUrl, apiKey: API_KEY, workspaceId: WORKSPACE_ID },
    requests,
    revokedKeys,
    authorizationOverrides,
    tokenScript,
    tokenGrant: (grantBaseUrl = baseUrl) => ({
      status: 200,
      body: {
        access_token: API_KEY,
        token_type: "Bearer",
        base_url: grantBaseUrl,
        workspace_id: WORKSPACE_ID,
        user_id: "usr_ada",
      },
    }),
    stop: () => server.stop(true),
  }
}
