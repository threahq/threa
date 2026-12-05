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
