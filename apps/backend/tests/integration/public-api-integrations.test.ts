import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn, type Mock } from "bun:test"
import type { Request, Response } from "express"
import { Pool } from "pg"
import { WORKSPACE_PERMISSION_SCOPES, WorkspaceIntegrationStatuses } from "@threahq/types"
import { addTestMember, setupTestDatabase, withTransaction } from "./setup"
import { WorkspaceIntegrationService, createLinearInstallState } from "../../src/features/workspace-integrations"
import { verifyLinearInstallState } from "../../src/features/workspace-integrations/crypto"
import { createApprovalGate, createIntegrationPublicApiHandlers } from "../../src/features/public-api"
import { DecisionService } from "../../src/features/decisions"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { workspaceId as makeWorkspaceId } from "../../src/lib/id"

const SECRET = "test-workspace-integration-secret"

function linearFetch(): Mock<typeof fetch> {
  return spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input.toString()
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    if (url === "https://api.linear.app/oauth/token") {
      return json({
        access_token: "at_x",
        refresh_token: "rt_x",
        token_type: "Bearer",
        expires_in: 86399,
        scope: "read",
      })
    }
    if (url === "https://api.linear.app/graphql") {
      return json({
        data: {
          organization: { id: "org_x", name: "Acme", urlKey: "acme" },
          viewer: { id: "lin_user", name: "Admin", email: null },
        },
      })
    }
    if (url === "https://api.linear.app/oauth/revoke") return new Response(null, { status: 200 })
    throw new Error(`Unexpected fetch URL: ${url}`)
  }) as unknown as Mock<typeof fetch>
}

describe("workspace integrations: user-bound install state and public API", () => {
  let pool: Pool
  let service: WorkspaceIntegrationService
  let handlers: ReturnType<typeof createIntegrationPublicApiHandlers>
  let ws: string
  const admin = { workosId: "", id: "" }
  const otherAdmin = { workosId: "", id: "" }
  const member = { workosId: "", id: "" }
  let fetchSpy: Mock<typeof fetch>

  beforeAll(async () => {
    pool = await setupTestDatabase()
    service = new WorkspaceIntegrationService({
      pool,
      github: { enabled: false, appId: "", appSlug: "", privateKey: "", integrationSecret: SECRET },
      linear: {
        enabled: true,
        clientId: "linear_client",
        clientSecret: "linear_secret",
        redirectUri: "https://threa.test/api/integrations/linear/callback",
        integrationSecret: SECRET,
      },
    })
    handlers = createIntegrationPublicApiHandlers({
      workspaceIntegrationService: service,
      approvalGate: createApprovalGate({
        decisionService: new DecisionService({
          pool,
          botChannelService: { isStreamActionableForBot: async () => false },
        }),
        workspaceService: { getWorkspaceById: (id) => WorkspaceRepository.findById(pool, id) },
      }),
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    ws = makeWorkspaceId()
    admin.workosId = `workos_a_${ws.slice(-10)}`
    otherAdmin.workosId = `workos_b_${ws.slice(-10)}`
    member.workosId = `workos_m_${ws.slice(-10)}`
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Integrations",
        slug: `int-${ws.slice(-8)}`,
        createdBy: admin.workosId,
      })
      admin.id = (await addTestMember(client, ws, admin.workosId, "admin")).id
      otherAdmin.id = (await addTestMember(client, ws, otherAdmin.workosId, "admin")).id
      member.id = (await addTestMember(client, ws, member.workosId, "member")).id
    })
    fetchSpy = linearFetch()
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  const callback = (state: string, workosUserId: string) =>
    service.handleLinearCallback({ state, code: "code_x", workosUserId })

  test("callback should refuse a state minted for another user", async () => {
    const state = createLinearInstallState(SECRET, { workspaceId: ws, userId: otherAdmin.id })

    await expect(callback(state, admin.workosId)).rejects.toMatchObject({
      status: 403,
      code: "INSTALL_STATE_USER_MISMATCH",
    })
    expect(await service.getLinearIntegration(ws)).toBeNull()
  })

  test("callback should refuse the bound user once they no longer hold workspace:admin", async () => {
    const state = createLinearInstallState(SECRET, { workspaceId: ws, userId: member.id })

    await expect(callback(state, member.workosId)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" })
  })

  const keyReq = (userId: string, extra: Partial<Request> = {}) =>
    ({
      workspaceId: ws,
      userApiKey: { id: "key_1", scopes: new Set([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]) },
      user: { id: userId },
      params: {},
      query: {},
      ...extra,
    }) as unknown as Request

  async function call(
    handler: (req: Request, res: Response) => Promise<void>,
    req: Request
  ): Promise<{ status: number; body: any }> {
    const out = { status: 200, body: undefined as any }
    const res = {
      status(code: number) {
        out.status = code
        return res
      },
      json(body: unknown) {
        out.body = body
        return res
      },
      end() {
        return res
      },
    } as unknown as Response
    await handler(req, res)
    return out
  }

  test("installUrl, list and delete should drive a Linear connection end to end", async () => {
    const minted = await call(
      handlers.createIntegrationInstallUrl,
      keyReq(admin.id, { params: { provider: "linear" } } as Partial<Request>)
    )
    const installUrl = new URL(minted.body.data.installUrl)
    expect(installUrl.origin + installUrl.pathname).toBe("https://linear.app/oauth/authorize")
    const state = installUrl.searchParams.get("state")!
    expect(verifyLinearInstallState(SECRET, state)).toEqual({ workspaceId: ws, userId: admin.id })

    await callback(state, admin.workosId)

    const listed = await call(handlers.listIntegrations, keyReq(admin.id))
    expect(listed.body.data.providers).toEqual([
      { provider: "github", configured: false },
      { provider: "linear", configured: true },
    ])
    expect(listed.body.data.installations).toEqual([
      expect.objectContaining({
        provider: "linear",
        status: WorkspaceIntegrationStatuses.ACTIVE,
        organizationName: "Acme",
      }),
    ])
    expect(JSON.stringify(listed.body)).not.toContain("at_x")
    const integrationId: string = listed.body.data.installations[0].id

    await expect(
      call(handlers.syncIntegration, keyReq(admin.id, { params: { integrationId } } as Partial<Request>))
    ).rejects.toMatchObject({ status: 400, code: "INTEGRATION_SYNC_UNSUPPORTED" })

    const deleted = await call(
      handlers.deleteIntegration,
      keyReq(admin.id, {
        params: { integrationId },
        userApiKey: undefined,
        sessionPermissions: new Set([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]),
      } as Partial<Request>)
    )
    expect(deleted.status).toBe(204)

    const got = await call(
      handlers.getIntegration,
      keyReq(admin.id, { params: { provider: "linear" } } as Partial<Request>)
    )
    expect(got.body.data.integration).toMatchObject({
      id: integrationId,
      status: WorkspaceIntegrationStatuses.INACTIVE,
    })
  })

  test("delete and sync should 404 an id that is not an installation in this workspace", async () => {
    const req = keyReq(admin.id, { params: { integrationId: "wsi_not_here" } } as Partial<Request>)

    await expect(call(handlers.deleteIntegration, req)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" })
    await expect(call(handlers.syncIntegration, req)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" })
  })

  test("installUrl should refuse a bot key, which has no user to bind", async () => {
    const req = {
      workspaceId: ws,
      botApiKey: { botId: "bot_1", scopes: new Set([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]) },
      params: { provider: "linear" },
    } as unknown as Request

    await expect(call(handlers.createIntegrationInstallUrl, req)).rejects.toMatchObject({
      status: 403,
      code: "USER_KEY_REQUIRED",
    })
  })
})
