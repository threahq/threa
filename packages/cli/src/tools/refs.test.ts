import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { afterEach, expect, spyOn, test } from "bun:test"
import { connectClient, fetchByPath, jsonResponse, textPayload } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

const STREAMS_LIST = "/api/v1/workspaces/ws_1/streams"
const USERS = {
  data: [{ id: "usr_p", name: "Pierre Boberg", slug: "pierre-boberg", email: "p@x.io", role: "member" }],
}
const CHANNEL_HIT = {
  data: [{ id: "stream_gen", slug: "general", displayName: "#general" }],
  hasMore: false,
}

function calledPaths(): string[] {
  return fetchSpy.mock.calls.map((call) => new URL(String(call[0])).pathname)
}

test("send_message accepts a #channel-slug and posts to the resolved stream path", async () => {
  fetchSpy.mockImplementation(
    fetchByPath((path) => {
      if (path === STREAMS_LIST) return jsonResponse(200, CHANNEL_HIT)
      return jsonResponse(201, { data: { id: "msg_new" } })
    })
  )
  const client = await connectClient()

  const result = (await client.callTool({
    name: "send_message",
    arguments: { stream_id: "#general", content: "hello" },
  })) as CallToolResult
  expect(result.isError).toBeFalsy()

  const postCall = fetchSpy.mock.calls.find((call) => (call[1] as RequestInit | undefined)?.method === "POST")
  expect(new URL(String(postCall?.[0])).pathname).toBe("/api/v1/workspaces/ws_1/streams/stream_gen/messages")
})

test("a stream tool errors with UNRESOLVED_REF when given an @user-slug (DM not queryable)", async () => {
  fetchSpy.mockImplementation(
    fetchByPath((path) => {
      if (path.endsWith("/users")) return jsonResponse(200, USERS)
      return jsonResponse(200, { data: { id: "stream_x" } })
    })
  )
  const client = await connectClient()

  const result = (await client.callTool({
    name: "read_stream",
    arguments: { stream_id: "@pierre-boberg" },
  })) as CallToolResult

  expect(result.isError).toBe(true)
  const payload = textPayload(result)
  expect(payload.code).toBe("UNRESOLVED_REF")
  expect(String(payload.message)).toContain("usr_p")
  // The main read never fired: no single-stream GET happened.
  expect(calledPaths().some((p) => p === "/api/v1/workspaces/ws_1/streams/stream_x")).toBe(false)
})
