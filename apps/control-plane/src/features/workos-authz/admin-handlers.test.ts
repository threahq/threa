import { afterEach, describe, expect, mock, test } from "bun:test"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { createBackofficeAuthzAdminHandlers, createInternalAuthzAdminHandlers } from "./admin-handlers"
import type { WorkosAuthzAdminService } from "./admin-service"

function createResponse() {
  const res: {
    statusCode: number
    body: unknown
    status: ReturnType<typeof mock>
    json: ReturnType<typeof mock>
    end: ReturnType<typeof mock>
  } = {
    statusCode: 200,
    body: undefined,
    status: mock(() => res),
    json: mock(() => res),
    end: mock(() => res),
  }
  res.status = mock((code: number) => {
    res.statusCode = code
    return res
  })
  res.end = mock(() => res)
  res.json = mock((body: unknown) => {
    res.body = body
    return res
  })
  return res
}

function createPoolWithOrg(orgId: string | null) {
  return {
    query: mock(async () => ({
      rows: orgId === null ? [] : [{ workos_organization_id: orgId }],
    })),
  } as any
}

function createAdminServiceStub() {
  return {
    changeRole: mock(async () => undefined),
    removeMember: mock(async () => undefined),
    assignRole: mock(async () => undefined),
  } as unknown as WorkosAuthzAdminService & {
    changeRole: ReturnType<typeof mock>
    removeMember: ReturnType<typeof mock>
    assignRole: ReturnType<typeof mock>
  }
}

describe("createInternalAuthzAdminHandlers", () => {
  afterEach(() => {
    mock.restore()
  })

  test("rejects when workspace not linked to a WorkOS org", async () => {
    const pool = createPoolWithOrg(null)
    const adminService = createAdminServiceStub()
    const handlers = createInternalAuthzAdminHandlers({ pool, adminService })
    const res = createResponse()

    await expect(
      handlers.changeRole(
        {
          params: { workspaceId: "ws_x", userId: "user_target" },
          body: { actor: { workosUserId: "user_caller" }, roleSlug: WORKSPACE_ROLE_SLUGS.ADMIN },
        } as any,
        res as any
      )
    ).rejects.toMatchObject({ status: 404, code: "NOT_LINKED" })
    expect(adminService.changeRole).not.toHaveBeenCalled()
  })

  test("should reject the guest role with 400 when changing a role", async () => {
    const pool = createPoolWithOrg("org_workos_123")
    const adminService = createAdminServiceStub()
    const handlers = createInternalAuthzAdminHandlers({ pool, adminService })
    const res = createResponse()

    await expect(
      handlers.changeRole(
        {
          params: { workspaceId: "ws_1", userId: "user_target" },
          body: { actor: { workosUserId: "user_caller" }, roleSlug: WORKSPACE_ROLE_SLUGS.GUEST },
        } as any,
        res as any
      )
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" })
    expect(adminService.changeRole).not.toHaveBeenCalled()
  })
})

describe("createBackofficeAuthzAdminHandlers", () => {
  afterEach(() => {
    mock.restore()
  })

  test("rejects when not authenticated", async () => {
    const pool = createPoolWithOrg("org_workos_123")
    const adminService = createAdminServiceStub()
    const handlers = createBackofficeAuthzAdminHandlers({ pool, adminService })
    const res = createResponse()

    await expect(
      handlers.changeRole(
        {
          params: { id: "ws_1", userId: "user_target" },
          body: { roleSlug: WORKSPACE_ROLE_SLUGS.ADMIN },
        } as any,
        res as any
      )
    ).rejects.toMatchObject({ status: 401, code: "NOT_AUTHENTICATED" })
  })
})
