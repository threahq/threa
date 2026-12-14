import { afterEach, expect, spyOn, test } from "bun:test"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { connectClient, jsonResponse, textPayload } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

test("should list both api tools alongside the hand-written ones", async () => {
  const client = await connectClient()

  const { tools } = await client.listTools()

  expect(tools.filter((t) => t.name.startsWith("api_")).map((t) => t.name)).toEqual(["api_search", "api_call"])
})

test("api_search should return matching operations with their method, path, scopes and params", async () => {
  const client = await connectClient()

  const result = (await client.callTool({
    name: "api_search",
    arguments: { query: "revoke invitation" },
  })) as CallToolResult

  expect(textPayload(result)).toMatchObject({
    total: 1,
    operations: [
      {
        operationId: "revokeInvitation",
        method: "POST",
        path: "/invitations/{invitationId}/revoke",
        scopes: ["members:write"],
        params: [{ name: "invitationId", in: "path", required: true }],
      },
    ],
  })
})

test("api_call should pass path, query, body and approval_token through to the request", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(201, { data: { sent: [], skipped: [] } }))
  const client = await connectClient()

  const result = (await client.callTool({
    name: "api_call",
    arguments: {
      operation_id: "createInvitations",
      body: { emails: ["a@example.com"], role: "admin" },
      approval_token: "tok_1",
    },
  })) as CallToolResult
  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
  const headers = init.headers as Record<string, string>

  expect({
    payload: textPayload(result),
    method: init.method,
    url,
    body: JSON.parse(String(init.body)),
    approval: headers["Threa-Approval"],
  }).toEqual({
    payload: { data: { sent: [], skipped: [] } },
    method: "POST",
    url: "https://app.threa.io/api/v1/workspaces/ws_1/invitations",
    body: { emails: ["a@example.com"], role: "admin" },
    approval: "tok_1",
  })
})

test("api_call should fill path params and query into the URL", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { data: { id: "dec_1", status: "pending" } }))
  const client = await connectClient()

  await client.callTool({
    name: "api_call",
    arguments: { operation_id: "getApproval", path: { approvalId: "dec_1" }, query: { x: ["1", "2"] } },
  })

  expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
    "https://app.threa.io/api/v1/workspaces/ws_1/approvals/dec_1?x=1&x=2"
  )
})

test("api_call should return APPROVAL_REQUIRED as an error carrying the approvalId and the retry steps", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(403, {
      error: "A human must approve this operation in Threa before it runs",
      code: "APPROVAL_REQUIRED",
      details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
    })
  )
  const client = await connectClient()

  const result = (await client.callTool({
    name: "api_call",
    arguments: { operation_id: "deleteIntegration", path: { integrationId: "int_1" } },
  })) as CallToolResult
  const payload = textPayload(result) as { code: string; details: unknown; hint: string }

  expect({ isError: result.isError, code: payload.code, details: payload.details }).toEqual({
    isError: true,
    code: "APPROVAL_REQUIRED",
    details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
  })
  expect(payload.hint).toContain("approval_token")
})
