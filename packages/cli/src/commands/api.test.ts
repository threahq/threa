import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run } from "../cli"
import { jsonResponse, TEST_CONFIG } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

function sent(index = 0): { method: string; url: string; headers: Record<string, string>; body: unknown } {
  const [url, init] = fetchSpy.mock.calls[index] as [string, RequestInit]
  return {
    method: String(init.method),
    url: String(url),
    headers: init.headers as Record<string, string>,
    body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
  }
}

test("should list matching operations without config or network when --list is given", async () => {
  const result = await run(["api", "--list", "invitation", "revoke", "--json"])

  const payload = JSON.parse(result.stdout) as { operations: Array<{ operationId: string; path: string }> }
  expect({
    exitCode: result.exitCode,
    ops: payload.operations.map((op) => `${op.operationId} ${op.path}`),
    requests: fetchSpy.mock.calls.length,
  }).toEqual({
    exitCode: 0,
    ops: ["revokeInvitation /invitations/{invitationId}/revoke"],
    requests: 0,
  })
})

test("should fill path, query and body from flags and pin the spec's API version", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { data: { id: "inv_1" } }))
  const dir = mkdtempSync(join(tmpdir(), "threa-api-test-"))
  const file = join(dir, "body.json")
  writeFileSync(file, JSON.stringify({ maxUses: 5 }))

  const result = await run(
    ["api", "updateInvitationLink", "--path", "invitationId=inv_1", "--data", `@${file}`, "--idempotency-key", "k-1"],
    { config: TEST_CONFIG }
  )
  const request = sent()

  expect({
    exitCode: result.exitCode,
    stdout: JSON.parse(result.stdout),
    method: request.method,
    url: request.url,
    body: request.body,
    key: request.headers["Idempotency-Key"],
    version: request.headers["Threa-Version"],
  }).toEqual({
    exitCode: 0,
    stdout: { data: { id: "inv_1" } },
    method: "PATCH",
    url: "https://app.threa.io/api/v1/workspaces/ws_1/invitations/inv_1",
    body: { maxUses: 5 },
    key: "k-1",
    version: "2026-12-14",
  })
})

test("should repeat a query key as an array and send --approval as Threa-Approval", async () => {
  fetchSpy.mockResolvedValue(jsonResponse(200, { data: [] }))

  const argv = ["listAuditEvents", "--query", "limit=5", "--query", "operation=a", "--query", "operation=b"]
  await run(["api", ...argv, "--approval", "tok"], { config: TEST_CONFIG })
  const request = sent()

  expect({ url: request.url, approval: request.headers["Threa-Approval"] }).toEqual({
    url: "https://app.threa.io/api/v1/workspaces/ws_1/audit?limit=5&operation=a&operation=b",
    approval: "tok",
  })
})

test("should exit 2 before any request on a bad path parameter, bad JSON, or a body the operation takes none of", async () => {
  const outcome = async (argv: string[]) => {
    const result = await run(["api", ...argv], { config: TEST_CONFIG })
    return [result.exitCode, JSON.parse(result.stderr).message]
  }

  expect({
    missingPath: await outcome(["revokeInvitation"]),
    unknownPath: await outcome(["revokeInvitation", "--path", "invitationId=inv_1", "--path", "nope=1"]),
    badJson: (await outcome(["createInvitations", "--data", "{nope"]))[0],
    bodyOnGet: await outcome(["listAuditEvents", "--data", "{}"]),
    bodyOnDelete: await outcome(["deleteIntegration", "--path", "integrationId=int_1", "--data", "{}"]),
    requests: fetchSpy.mock.calls.length,
  }).toEqual({
    missingPath: [2, "revokeInvitation needs path parameter invitationId"],
    unknownPath: [2, "revokeInvitation has no path parameter nope"],
    badJson: 2,
    bodyOnGet: [2, "listAuditEvents takes no request body"],
    bodyOnDelete: [2, "deleteIntegration takes no request body"],
    requests: 0,
  })
})

test("should exit 1 with the approvalId and the CLI's approval steps on APPROVAL_REQUIRED", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(403, {
      error: "A human must approve this operation in Threa before it runs",
      code: "APPROVAL_REQUIRED",
      details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
    })
  )

  const result = await run(["api", "deleteIntegration", "--path", "integrationId=int_1"], { config: TEST_CONFIG })
  const err = JSON.parse(result.stderr) as { code: string; details: unknown; hint: string }

  expect({ exitCode: result.exitCode, code: err.code, details: err.details }).toEqual({
    exitCode: 1,
    code: "APPROVAL_REQUIRED",
    details: { approvalId: "dec_1", expiresAt: "2026-12-14T12:00:00.000Z" },
  })
  expect(err.hint).toContain("threa api getApproval --path approvalId=dec_1")
})
