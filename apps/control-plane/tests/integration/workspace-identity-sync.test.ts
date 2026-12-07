import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { StubWorkosOrgService } from "@threahq/backend-common"
import type { InvitationShadowService } from "../../src/features/invitation-shadows"
import { OUTBOX_STREAM_CONNECTION_SYNC } from "../../src/features/stream-connections"
import type { PlatformAdminSyncService } from "../../src/features/platform-admin"
import {
  ControlPlaneWorkspaceService,
  createWorkspaceHandlers,
  WorkspaceRegistryRepository,
  type WorkosOrganizationProvisioner,
} from "../../src/features/workspaces"
import type { KvClient } from "../../src/lib/cloudflare-kv-client"
import type { RegionalClient } from "../../src/lib/regional-client"
import { setupTestDatabase } from "./setup"

describe("workspace identity sync", () => {
  let pool: Pool
  const workspaceIds: string[] = []
  const connectionIds: string[] = []
  let workos: StubWorkosOrgService

  function handlers() {
    const workspaceService = new ControlPlaneWorkspaceService({
      pool,
      regionalClient: {} as RegionalClient,
      workosOrgService: workos,
      workosOrganizationProvisioner: {} as WorkosOrganizationProvisioner,
      kvClient: {} as KvClient,
      platformAdminSync: {} as PlatformAdminSyncService,
      availableRegions: ["eu"],
      requireWorkspaceCreationInvite: false,
    })
    return createWorkspaceHandlers({ workspaceService, shadowService: {} as InvitationShadowService })
  }

  async function seedWorkspaceWithOrganization(): Promise<{ workspaceId: string; organizationId: string }> {
    const workspaceId = await seedWorkspace()
    const { id: organizationId } = await workos.createOrganization({ name: "Before", externalId: workspaceId })
    await WorkspaceRegistryRepository.setWorkosOrganizationId(pool, workspaceId, organizationId)
    return { workspaceId, organizationId }
  }

  async function seedWorkspace(): Promise<string> {
    const id = `ws_name_${crypto.randomUUID().replaceAll("-", "")}`
    workspaceIds.push(id)
    await WorkspaceRegistryRepository.insert(pool, {
      id,
      name: "Before",
      slug: id.replaceAll("_", "-"),
      region: "eu",
      createdByWorkosUserId: "workos_user_1",
    })
    return id
  }

  async function sync(workspaceId: string, body: unknown): Promise<number | { status?: number; code?: string }> {
    let status = 0
    const res = {
      status: (code: number) => {
        status = code
        return res
      },
      send: () => res,
    } as unknown as Response
    const req = { params: { workspaceId }, body } as unknown as Request
    try {
      await handlers().syncIdentity(req, res)
      return status
    } catch (error) {
      const { status: errorStatus, code } = error as { status?: number; code?: string }
      return { status: errorStatus, code }
    }
  }

  async function seedConnection(params: {
    host: string
    partner: string | null
    state: "invited" | "active" | "revoked"
  }): Promise<string> {
    const id = `strconn_${crypto.randomUUID().replaceAll("-", "")}`
    connectionIds.push(id)
    await pool.query(
      `INSERT INTO stream_connections (id, host_workspace_id, host_stream_id, invited_by, state, token_hash, expires_at,
                                       partner_workspace_id)
       VALUES ($1, $2, $3, 'usr_inviter', $4, $5, NOW() + INTERVAL '1 day', $6)`,
      [id, params.host, `stream_${id}`, params.state, `hash_${id}`, params.partner]
    )
    return id
  }

  async function revisions(ids: string[]): Promise<number[]> {
    const result = await pool.query<{ id: string; revision: number }>(
      "SELECT id, revision FROM stream_connections WHERE id = ANY($1)",
      [ids]
    )
    const byId = new Map(result.rows.map((row) => [row.id, row.revision]))
    return ids.map((id) => byId.get(id) ?? -1)
  }

  async function syncEvents(ids: string[]): Promise<string[]> {
    const result = await pool.query<{ connection_id: string }>(
      `SELECT payload->>'connectionId' AS connection_id FROM outbox
       WHERE event_type = $1 AND payload->>'connectionId' = ANY($2)`,
      [OUTBOX_STREAM_CONNECTION_SYNC, ids]
    )
    return result.rows.map((row) => row.connection_id).toSorted()
  }

  async function storedName(workspaceId: string) {
    return (await WorkspaceRegistryRepository.findById(pool, workspaceId))?.name
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  beforeEach(() => {
    workos = new StubWorkosOrgService()
  })

  afterAll(async () => {
    await pool.query("DELETE FROM stream_connections WHERE id = ANY($1)", [connectionIds])
    await pool.query("DELETE FROM outbox WHERE event_type = $1 AND payload->>'connectionId' = ANY($2)", [
      OUTBOX_STREAM_CONNECTION_SYNC,
      connectionIds,
    ])
    await pool.query("DELETE FROM workspace_registry WHERE id = ANY($1)", [workspaceIds])
    await pool.end()
  })

  test("stores the region's current name, trimmed by the shared rule", async () => {
    const workspaceId = await seedWorkspace()

    const result = await sync(workspaceId, { name: "  After  ", iconKey: null })

    expect({ result, stored: await storedName(workspaceId) }).toEqual({ result: 204, stored: "After" })
  })

  test("should store name and icon and rename WorkOS on every call when the workspace has an organization", async () => {
    const { workspaceId, organizationId } = await seedWorkspaceWithOrganization()
    const iconKey = `avatars/${workspaceId}/workspace/1700000000000`
    const rename = spyOn(workos, "renameOrganization")

    const results = [
      await sync(workspaceId, { name: "After", iconKey }),
      await sync(workspaceId, { name: "After", iconKey }),
    ]
    const row = await WorkspaceRegistryRepository.findById(pool, workspaceId)

    expect({
      results,
      stored: { name: row?.name, iconKey: row?.icon_key },
      organizationName: workos.organizationNames.get(organizationId),
      renameCalls: rename.mock.calls.length,
    }).toEqual({
      results: [204, 204],
      stored: { name: "After", iconKey },
      organizationName: "After",
      renameCalls: 2,
    })
  })

  test("should re-sync only the workspace's active connections, on both sides, when its name or icon changes", async () => {
    const { workspaceId, organizationId } = await seedWorkspaceWithOrganization()
    const other = `ws_other_${crypto.randomUUID().replaceAll("-", "")}`
    const asHost = await seedConnection({ host: workspaceId, partner: other, state: "active" })
    const asPartner = await seedConnection({ host: other, partner: workspaceId, state: "active" })
    const invited = await seedConnection({ host: workspaceId, partner: null, state: "invited" })
    const disconnected = await seedConnection({ host: other, partner: workspaceId, state: "revoked" })
    const ids = [asHost, asPartner, invited, disconnected]
    const iconKey = `avatars/${workspaceId}/workspace/1700000000000`
    const rename = spyOn(workos, "renameOrganization")

    const snapshot = async () => ({ revisions: await revisions(ids), events: await syncEvents(ids) })
    await sync(workspaceId, { name: "Before", iconKey: null })
    const unchanged = await snapshot()
    await sync(workspaceId, { name: "After", iconKey: null })
    const renamed = await snapshot()
    await sync(workspaceId, { name: "After", iconKey })
    const iconChanged = await snapshot()

    expect({
      unchanged,
      renamed,
      iconChanged,
      renameCalls: rename.mock.calls.length,
      organizationName: workos.organizationNames.get(organizationId),
    }).toEqual({
      unchanged: { revisions: [1, 1, 1, 1], events: [] },
      renamed: { revisions: [2, 2, 1, 1], events: [asHost, asPartner].toSorted() },
      iconChanged: { revisions: [3, 3, 1, 1], events: [asHost, asHost, asPartner, asPartner].toSorted() },
      renameCalls: 3,
      organizationName: "After",
    })
  })

  test("should fail so the region retries when WorkOS rejects the rename", async () => {
    const { workspaceId } = await seedWorkspaceWithOrganization()
    spyOn(workos, "renameOrganization").mockRejectedValue(new Error("WorkOS unavailable"))

    const result = await sync(workspaceId, { name: "After", iconKey: null })

    expect({ result, stored: await storedName(workspaceId) }).toEqual({
      result: { status: undefined, code: undefined },
      stored: "After",
    })
  })

  test("answers 404 for a workspace not registered yet, so the region retries", async () => {
    expect(await sync("ws_missing", { name: "After", iconKey: null })).toEqual({ status: 404, code: "NOT_FOUND" })
  })

  test("rejects a name the creation rule rejects without writing", async () => {
    const workspaceId = await seedWorkspace()

    const result = await sync(workspaceId, { name: " ", iconKey: null })

    expect({ result, stored: await storedName(workspaceId) }).toEqual({
      result: { status: 400, code: "VALIDATION_ERROR" },
      stored: "Before",
    })
  })
})
