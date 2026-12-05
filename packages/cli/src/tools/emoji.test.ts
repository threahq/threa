import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { afterEach, expect, spyOn, test } from "bun:test"
import { connectClient, jsonResponse, textPayload } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

test("list_emoji maps args to the wire query and passes the list envelope through incl. cursor", async () => {
  const page = {
    data: [{ shortcode: ":shipit:", type: "custom", aliases: [], imageUrl: "/x.webp" }],
    hasMore: true,
    cursor: "shipit",
  }
  fetchSpy.mockResolvedValue(jsonResponse(200, page))
  const client = await connectClient()

  const tools = await client.listTools()
  expect(tools.tools.map((t) => t.name)).toContain("list_emoji")

  const result = (await client.callTool({
    name: "list_emoji",
    arguments: { type: "custom", query: "ship", after: "a", limit: 20 },
  })) as CallToolResult
  expect(result.isError).toBeFalsy()

  const url = new URL(String(fetchSpy.mock.calls[0]?.[0]))
  expect(url.pathname).toBe("/api/v1/workspaces/ws_1/emojis")
  expect(Object.fromEntries(url.searchParams)).toEqual({ type: "custom", query: "ship", after: "a", limit: "20" })
  expect(textPayload(result)).toEqual(page)
})

test("list_emoji most_used reads the key owner's ranking, filtered and capped, with no cursor", async () => {
  const ranked = { data: [{ shortcode: ":fire:", type: "native", emoji: "🔥", aliases: [] }] }
  fetchSpy.mockResolvedValue(jsonResponse(200, ranked))
  const client = await connectClient()

  const result = (await client.callTool({
    name: "list_emoji",
    arguments: { most_used: true, type: "native", query: "fi", limit: 10 },
  })) as CallToolResult
  expect(result.isError).toBeFalsy()

  const url = new URL(String(fetchSpy.mock.calls[0]?.[0]))
  expect(url.pathname).toBe("/api/v1/workspaces/ws_1/me/most-used-emojis")
  expect(Object.fromEntries(url.searchParams)).toEqual({ type: "native", query: "fi", limit: "10" })
  expect(textPayload(result)).toEqual(ranked)
})

test("list_emoji most_used with after is an input error before any HTTP", async () => {
  const client = await connectClient()

  const result = (await client.callTool({
    name: "list_emoji",
    arguments: { most_used: true, after: "fire" },
  })) as CallToolResult

  expect(result.isError).toBe(true)
  expect((textPayload(result) as { code: string }).code).toBe("INVALID_ARGUMENT")
  expect(fetchSpy).not.toHaveBeenCalled()
})
