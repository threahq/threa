import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { afterEach, expect, spyOn, test } from "bun:test"
import { connectClient, jsonResponse, requestBody, requestInit, textPayload } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

function callbackHeader(index = 0): string | undefined {
  const headers = requestInit(fetchSpy, index).headers as Record<string, string> | undefined
  return headers?.["X-Threa-Callback-Token"]
}

function pathOf(index: number): string {
  return new URL(String(fetchSpy.mock.calls[index]?.[0])).pathname
}

async function claim(client: Awaited<ReturnType<typeof connectClient>>): Promise<void> {
  fetchSpy.mockResolvedValueOnce(jsonResponse(200, { data: { id: "dlg_1", claimToken: "tok_stored" } }))
  await client.callTool({
    name: "claim_delegation",
    arguments: { delegation_id: "dlg_1", claimed_by_label: "runner" },
  })
}

test("finish_delegation complete posts to /complete, sends the token, and clears it so a later call errors", async () => {
  const client = await connectClient()
  await claim(client)

  fetchSpy.mockResolvedValueOnce(jsonResponse(200, { data: { id: "dlg_1", status: "completed" } }))
  const completed = (await client.callTool({
    name: "finish_delegation",
    arguments: { delegation_id: "dlg_1", outcome: "complete", result_markdown: "Shipped it." },
  })) as CallToolResult
  expect(completed.isError).toBeFalsy()

  expect(pathOf(1)).toBe("/api/v1/workspaces/ws_1/delegations/dlg_1/complete")
  expect(requestBody(fetchSpy, 1)).toEqual({ resultMarkdown: "Shipped it." })
  expect(callbackHeader(1)).toBe("tok_stored")

  const second = (await client.callTool({
    name: "finish_delegation",
    arguments: { delegation_id: "dlg_1", outcome: "complete", result_markdown: "again" },
  })) as CallToolResult
  expect(second.isError).toBe(true)
  expect(textPayload(second).code).toBe("MISSING_CLAIM_TOKEN")
  expect(fetchSpy.mock.calls.length).toBe(2)
})

test("claim_delegation surfaces a 409 lost race as an isError result", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(409, { error: "Delegation is not open to claim", code: "DELEGATION_NOT_OPEN" })
  )
  const client = await connectClient()

  const result = (await client.callTool({
    name: "claim_delegation",
    arguments: { delegation_id: "dlg_1", claimed_by_label: "runner" },
  })) as CallToolResult

  expect(result.isError).toBe(true)
  expect(textPayload(result).code).toBe("DELEGATION_NOT_OPEN")
})
