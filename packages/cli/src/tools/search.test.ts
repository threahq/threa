import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { afterEach, expect, spyOn, test } from "bun:test"
import { connectClient, fetchByPath, jsonResponse, textPayload } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

test("search what=memos with mine on a bot key is an isError result before any search", async () => {
  fetchSpy.mockImplementation(fetchByPath(() => jsonResponse(200, { data: { kind: "bot", botId: "bot_1" } })))
  const client = await connectClient()

  const result = (await client.callTool({ name: "search", arguments: { what: "memos", mine: true } })) as CallToolResult

  expect({ isError: result.isError, payload: textPayload(result), paths: fetchSpy.mock.calls.length }).toEqual({
    isError: true,
    payload: { code: "INVALID_ARGUMENT", message: "mine needs a personal key; this key belongs to a bot" },
    paths: 1,
  })
})

test("search rejects a filter the chosen what does not support before any HTTP call", async () => {
  const client = await connectClient()

  const result = (await client.callTool({
    name: "search",
    arguments: { what: "attachments", query: "x", memo_type: ["conversation"], type: ["channel"] },
  })) as CallToolResult

  expect(result.isError).toBe(true)
  const payload = textPayload(result)
  expect(payload.code).toBe("UNSUPPORTED_FILTER")
  expect(String(payload.message)).toContain("memo_type")
  expect(String(payload.message)).toContain("type")
  expect(String(payload.message)).toContain("content_types")
  expect(fetchSpy).not.toHaveBeenCalled()
})
