import { afterAll, beforeAll, expect, mock, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { ISO_INSTANT_FORMAT } from "../ops"
import { textPayload } from "../test-support"
import { FAKE_MESSAGE_SEARCH, FAKE_OWED_RESULT, startFakeMemoryService } from "./fake-service"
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

test("a conversation the key cannot see is an isError result carrying the service's code", async () => {
  const result = await call("read_conversation", { conversation_id: "conv_missing" })

  expect({ isError: result.isError, code: textPayload(result).code }).toEqual({ isError: true, code: "NOT_FOUND" })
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
