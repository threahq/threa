import { describe, expect, mock, test } from "bun:test"
import type { Request, Response } from "express"
import { createWorkspaceHandlers } from "./handlers"

function createResponse() {
  const res: any = { statusCode: 200 }
  res.status = mock((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = mock((body: unknown) => {
    res.body = body
    return res
  })
  return res as Response & { body: unknown; statusCode: number }
}

describe("workspace.list", () => {
  function listHandlers(canCreate: () => Promise<boolean>) {
    const workspaceService = { listForUser: mock(async () => []), canCreate: mock(canCreate) } as any
    const shadowService = { listPendingForEmail: mock(async () => []) } as any
    return createWorkspaceHandlers({ workspaceService, shadowService })
  }
  const req = { workosUserId: "workos_user_1", authUser: { email: "user@example.com" } } as unknown as Request

  test("still lists workspaces when the eligibility lookup fails, leaving creation to the create check", async () => {
    const res = createResponse()
    await listHandlers(async () => {
      throw new Error("WorkOS unavailable")
    }).list(req, res)
    expect(res.body).toEqual({ workspaces: [], pendingInvitations: [], canCreateWorkspace: true })
  })
})
