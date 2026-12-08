import { afterAll, beforeAll, expect, mock, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { ISO_INSTANT_FORMAT } from "../ops"
import { textPayload } from "../test-support"
import {
  FAKE_CONVERSATION_DETAIL,
  FAKE_CONVERSATIONS,
  FAKE_DETAIL,
  FAKE_MESSAGE_SEARCH,
  FAKE_OWED_RESULT,
  FAKE_RECALL,
  FAKE_SEARCH_RESULT,
  startFakeMemoryService,
} from "./fake-service"
import { createMemoryMcpServer } from "./mcp"

let fake: ReturnType<typeof startFakeMemoryService>
let client: Client

beforeAll(async () => {
  // Earlier files in the same run leave a reset spy on global fetch; these tests talk to a real server.
  mock.restore()
  fake = startFakeMemoryService()
  const server = createMemoryMcpServer(fake.config)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: "test", version: "0.0.0" })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
})

afterAll(async () => {
  await client.close()
  await fake.stop()
})

const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult

test("the server exposes exactly the memo, message, conversation and whoami tools", async () => {
  const { tools } = await client.listTools()

  expect(tools.map((tool) => tool.name).toSorted()).toEqual([
    "get_memo",
    "list_conversations",
    "read_conversation",
    "recall_memos",
    "search_memos",
    "search_messages",
    "whoami",
  ])
})

test("list_conversations and read_conversation send their inputs and pass the answers through", async () => {
  fake.requests.length = 0

  const list = await call("list_conversations", { stream_id: "stream_1", cursor: "cursor_page_2", limit: 5 })
  const read = await call("read_conversation", { conversation_id: "conv_1" })

  expect({
    payloads: [textPayload(list), textPayload(read)],
    paths: fake.requests.map((request) => `${request.method} ${request.path}`),
  }).toEqual({
    payloads: [FAKE_CONVERSATIONS, { data: FAKE_CONVERSATION_DETAIL }],
    paths: [
      "GET /api/v1/workspaces/ws_mem/conversations?stream=stream_1&cursor=cursor_page_2&limit=5",
      "GET /api/v1/workspaces/ws_mem/conversations/conv_1",
    ],
  })
})

test("a conversation the key cannot see is an isError result carrying the service's code", async () => {
  const result = await call("read_conversation", { conversation_id: "conv_missing" })

  expect({ isError: result.isError, code: textPayload(result).code }).toEqual({ isError: true, code: "NOT_FOUND" })
})

test("search_messages tells the agent that read_conversation opens a hit's conversation", async () => {
  const { tools } = await client.listTools()
  const description = tools.find((tool) => tool.name === "search_messages")?.description ?? ""

  expect(description.includes("read_conversation")).toBe(true)
})

test("search_messages sends its inputs to /search, dates as UTC instants, and passes the answer through", async () => {
  fake.requests.length = 0

  const result = await call("search_messages", {
    query: "launch",
    phrases: ["second week"],
    from: "usr_ada",
    type: ["thread"],
    after: "2026-03-01",
    deep: true,
    refine: ["only the final decision"],
    limit: 5,
  })

  expect({ isError: result.isError, payload: textPayload(result), requests: fake.requests }).toEqual({
    isError: undefined,
    payload: FAKE_MESSAGE_SEARCH,
    requests: [
      {
        method: "POST",
        path: "/api/v1/workspaces/ws_mem/search",
        body: {
          query: "launch",
          phrases: ["second week"],
          from: "usr_ada",
          type: ["thread"],
          after: "2026-03-01T00:00:00.000Z",
          limit: 5,
          deep: true,
          refine: ["only the final decision"],
        },
      },
    ],
  })
})

test("each tool passes the service's response through, and search sends no streams filter", async () => {
  const results = {
    search: textPayload(await call("search_memos", { query: "launch", knowledge_type: ["decision"], limit: 5 })),
    get: textPayload(await call("get_memo", { memo_id: "memo_1" })),
    recall: textPayload(await call("recall_memos", { message: "when is the launch?" })),
    whoami: textPayload(await call("whoami")),
  }
  const searchRequest = fake.requests.find((request) => request.path.endsWith("/memos/search"))

  expect({ results, searchBody: searchRequest?.body }).toEqual({
    results: {
      search: { data: [FAKE_SEARCH_RESULT] },
      get: { data: FAKE_DETAIL },
      recall: FAKE_RECALL,
      whoami: {
        principal: { kind: "user", workspaceId: "ws_mem", userId: "usr_ada" },
        declaredPrincipal: null,
        baseUrl: fake.config.baseUrl,
        workspaceId: "ws_mem",
      },
    },
    searchBody: { query: "launch", knowledgeType: ["decision"], limit: 5 },
  })
})

test("whoami describes what the memory service returns: no bots, no API version", async () => {
  const { tools } = await client.listTools()
  const description = tools.find((tool) => tool.name === "whoami")?.description ?? ""

  expect({ mentionsUser: /user/i.test(description), offTopic: description.match(/bot|api version/gi) }).toEqual({
    mentionsUser: true,
    offTopic: null,
  })
})

test("search_memos sends date-only and offset dates as UTC instants", async () => {
  fake.requests.length = 0

  const result = await call("search_memos", { after: "2026-03-01", before: "2026-04-01T00:00:00+01:00" })

  expect({ isError: result.isError, body: fake.requests[0]?.body }).toEqual({
    isError: undefined,
    body: { after: "2026-03-01T00:00:00.000Z", before: "2026-03-31T23:00:00.000Z" },
  })
})

test("search_memos with mine filters on the key's user and returns the owner and due date", async () => {
  fake.requests.length = 0

  const result = await call("search_memos", { mine: true })

  expect({
    payload: textPayload(result),
    requests: fake.requests.map(({ method, path, body }) => ({ method, path, body })),
  }).toEqual({
    payload: { data: [FAKE_OWED_RESULT] },
    requests: [
      { method: "GET", path: "/api/v1/workspaces/ws_mem/me", body: undefined },
      { method: "POST", path: "/api/v1/workspaces/ws_mem/memos/search", body: { ownerUserId: "usr_ada" } },
    ],
  })
})

test("search_memos with an unparseable date is an isError result naming the argument, before any request", async () => {
  fake.requests.length = 0

  const results = await Promise.all([
    call("search_memos", { after: "March 1 2026" }),
    call("search_memos", { before: "2026-02-31" }),
  ])

  expect({
    errors: results.map((result) => ({ isError: result.isError, payload: textPayload(result) })),
    requests: fake.requests,
  }).toEqual({
    errors: [
      {
        isError: true,
        payload: { code: "INVALID_ARGUMENT", message: `after must be ${ISO_INSTANT_FORMAT}, got "March 1 2026"` },
      },
      {
        isError: true,
        payload: { code: "INVALID_ARGUMENT", message: `before must be ${ISO_INSTANT_FORMAT}, got "2026-02-31"` },
      },
    ],
    requests: [],
  })
})

test("a memo the key cannot see is an isError result carrying the service's code", async () => {
  const result = await call("get_memo", { memo_id: "memo_missing" })

  expect({ isError: result.isError, code: textPayload(result).code }).toEqual({ isError: true, code: "NOT_FOUND" })
})
