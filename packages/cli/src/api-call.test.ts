import { afterEach, expect, spyOn, test } from "bun:test"
import { callOperationAwaitingApproval, requireOperation } from "./api-call"
import { ThreaApiClient, ThreaApiError } from "./api-client"
import { buildApiIndex, findOperation, loadApiIndex, searchOperations } from "./api-spec"
import { jsonResponse } from "./test-support"
import { ToolInputError } from "./tools/result"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

const SPEC = {
  info: { version: "2026-12-14" },
  paths: {
    "/api/v1/workspaces/{workspaceId}/invitations": {
      post: {
        operationId: "createInvitations",
        summary: "Invite people by email",
        tags: ["Members"],
        security: [{ apiKey: ["members:write"] }],
        parameters: [
          { $ref: "#/components/parameters/ThreaVersion" },
          { name: "workspaceId", in: "path", required: true, schema: { type: "string" } },
          { name: "Threa-Approval", in: "header", required: false, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $schema: "x", type: "object", properties: { emails: { type: "array" } } },
            },
          },
        },
      },
    },
    "/api/v1/workspaces/{workspaceId}/attachments": {
      post: {
        operationId: "uploadAttachment",
        summary: "Upload",
        requestBody: { content: { "multipart/form-data": { schema: {} } } },
      },
    },
  },
}

test("should index operations relative to the workspace, keeping params, scopes, approval and body", () => {
  expect(buildApiIndex(SPEC)).toEqual({
    version: "2026-12-14",
    operations: [
      {
        operationId: "createInvitations",
        method: "POST",
        path: "/invitations",
        summary: "Invite people by email",
        tag: "Members",
        scopes: ["members:write"],
        approvalGated: true,
        params: [],
        body: { required: true, schema: { type: "object", properties: { emails: { type: "array" } } } },
      },
      {
        operationId: "uploadAttachment",
        method: "POST",
        path: "/attachments",
        summary: "Upload",
        scopes: [],
        approvalGated: false,
        params: [],
        unsupported: "sends multipart/form-data",
      },
    ],
  })
})

test("should find admin operations in the repo spec by words in their id, summary or scope", () => {
  const index = loadApiIndex()

  expect({
    byWords: searchOperations(index, "invitation revoke").map((op) => op.operationId),
    byScope: searchOperations(index, "members:write").some((op) => op.operationId === "changeMemberRole"),
    caseInsensitive: findOperation(index, "getapproval")?.path,
  }).toEqual({
    byWords: ["revokeInvitation"],
    byScope: true,
    caseInsensitive: "/approvals/{approvalId}",
  })
})

test("should suggest near operationIds when one is unknown", () => {
  const error = (() => {
    try {
      return requireOperation(loadApiIndex(), "listInvitation")
    } catch (e) {
      return e
    }
  })() as ToolInputError

  expect({ code: error.code, hint: error.hint }).toEqual({
    code: "UNKNOWN_OPERATION",
    hint: "Did you mean: listInvitations?",
  })
})

function approvalRequired(): Response {
  return jsonResponse(403, {
    error: "A human must approve this operation in Threa before it runs",
    code: "APPROVAL_REQUIRED",
    details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
  })
}

function approval(status: string, extra: { token?: string; note?: string | null } = {}): Response {
  return jsonResponse(200, {
    data: { id: "dec_1", operationId: "createInvitations", status, expiresAt: null, note: null, ...extra },
  })
}

function calls(): Array<{ method: string; path: string; headers: Record<string, string>; body?: string }> {
  return fetchSpy.mock.calls.map((call) => {
    const init = call[1] as RequestInit
    return {
      method: String(init.method),
      path: new URL(String(call[0])).pathname,
      headers: init.headers as Record<string, string>,
      ...(init.body ? { body: String(init.body) } : {}),
    }
  })
}

test("should poll getApproval until approved, then retry the same call with the token and Idempotency-Key", async () => {
  fetchSpy
    .mockResolvedValueOnce(approvalRequired())
    .mockResolvedValueOnce(approval("pending"))
    .mockResolvedValueOnce(approval("approved", { token: "tok_1", note: "only the contractors" }))
    .mockResolvedValueOnce(jsonResponse(201, { data: { sent: [], skipped: [] } }))
  const delays: number[] = []
  const client = new ThreaApiClient({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    sleep: async (ms) => {
      delays.push(ms)
    },
  })
  const index = loadApiIndex()
  const op = requireOperation(index, "createInvitations")

  const result = await callOperationAwaitingApproval(client, index, op, {
    body: { emails: ["a@example.com"], role: "admin" },
  })

  const [first, , , retry] = calls()
  expect({
    result,
    delays,
    paths: calls().map((c) => `${c.method} ${c.path}`),
    sameKey: first!.headers["Idempotency-Key"] === retry!.headers["Idempotency-Key"],
    sameBody: first!.body === retry!.body,
    firstHasApproval: "Threa-Approval" in first!.headers,
    retryApproval: retry!.headers["Threa-Approval"],
    version: retry!.headers["Threa-Version"],
  }).toEqual({
    result: { result: { data: { sent: [], skipped: [] } }, approval: { id: "dec_1", note: "only the contractors" } },
    delays: [2_000, 3_000],
    paths: [
      "POST /api/v1/workspaces/ws_1/invitations",
      "GET /api/v1/workspaces/ws_1/approvals/dec_1",
      "GET /api/v1/workspaces/ws_1/approvals/dec_1",
      "POST /api/v1/workspaces/ws_1/invitations",
    ],
    sameKey: true,
    sameBody: true,
    firstHasApproval: false,
    retryApproval: "tok_1",
    version: index.version,
  })
})

test("should return the result with no approval when the call needs none", async () => {
  fetchSpy.mockResolvedValueOnce(jsonResponse(201, { data: { sent: [], skipped: [] } }))
  const client = new ThreaApiClient({ baseUrl: "https://app.threa.io", workspaceId: "ws_1", apiKey: "k" })
  const index = loadApiIndex()

  const result = await callOperationAwaitingApproval(client, index, requireOperation(index, "createInvitations"), {
    body: { emails: ["a@example.com"], role: "member" },
  })

  expect(result).toEqual({ result: { data: { sent: [], skipped: [] } }, approval: null })
})

test("should stop waiting with APPROVAL_DENIED carrying the human's note when they deny", async () => {
  fetchSpy
    .mockResolvedValueOnce(approvalRequired())
    .mockResolvedValueOnce(approval("denied", { note: "ask Mia first" }))
  const client = new ThreaApiClient({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_uk_secret",
    sleep: async () => {},
  })
  const index = loadApiIndex()

  const error = (await callOperationAwaitingApproval(client, index, requireOperation(index, "createInvitations"), {
    body: { emails: ["a@example.com"], role: "admin" },
  }).catch((e) => e)) as ToolInputError

  expect({
    code: error.code,
    message: error.message,
    details: error.details,
    calls: fetchSpy.mock.calls.length,
  }).toEqual({
    code: "APPROVAL_DENIED",
    message: "approval dec_1 is denied: ask Mia first",
    details: { approvalId: "dec_1", note: "ask Mia first" },
    calls: 2,
  })
})

test("should surface the approval as a ThreaApiError with approvalId when not waiting", async () => {
  fetchSpy.mockResolvedValueOnce(approvalRequired())
  const client = new ThreaApiClient({ baseUrl: "https://app.threa.io", workspaceId: "ws_1", apiKey: "k" })

  const error = (await client.post("/invitations", {}).catch((e) => e)) as ThreaApiError

  expect({ code: error.code, details: error.details }).toEqual({
    code: "APPROVAL_REQUIRED",
    details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
  })
  expect(error.hint).toContain("getApproval")
})
