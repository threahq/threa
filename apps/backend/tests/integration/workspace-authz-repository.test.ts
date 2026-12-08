import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import type { Pool } from "pg"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { WorkspaceUserPermissionsRepository } from "../../src/features/workspace-authz"
import { setupTestDatabase } from "./setup"

const WORKSPACE_ID = "ws_authz_repo_test"
const OTHER_WORKSPACE_ID = "ws_authz_repo_other"
const USER_ID = "workos_user_authz_repo_test"

describe("WorkspaceUserPermissionsRepository", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query(
      `DELETE FROM workspace_user_permissions
       WHERE workspace_id = ANY($1::text[])`,
      [[WORKSPACE_ID, OTHER_WORKSPACE_ID]]
    )
  })

  describe("upsert", () => {
    test("rejects a stale upsert via the timestamp guard (INV-20)", async () => {
      const t0 = new Date("2026-01-01T00:00:00Z")
      const tStale = new Date("2025-12-31T23:00:00Z")
      await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.ADMIN],
        status: "active",
        lastEventAt: t0,
      })
      const stale = await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.MEMBER],
        status: "active",
        lastEventAt: tStale,
      })
      expect(stale).toBeNull()
      const persisted = await WorkspaceUserPermissionsRepository.getByWorkspaceAndUser(pool, WORKSPACE_ID, USER_ID)
      expect(persisted?.roleSlugs).toEqual([WORKSPACE_ROLE_SLUGS.ADMIN])
    })

    test("equal timestamp does not overwrite (strict <, INV-20)", async () => {
      const t0 = new Date("2026-01-01T00:00:00Z")
      await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.ADMIN],
        status: "active",
        lastEventAt: t0,
      })
      const replay = await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.MEMBER],
        status: "active",
        lastEventAt: t0,
      })
      expect(replay).toBeNull()
    })
  })

  describe("markRemoved", () => {
    test("should preserve the row when a stale removal arrives", async () => {
      const t0 = new Date("2026-01-01T00:00:00Z")
      const tStale = new Date("2025-12-31T23:00:00Z")
      await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.ADMIN],
        status: "active",
        lastEventAt: t0,
      })
      const removed = await WorkspaceUserPermissionsRepository.markRemoved(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        eventCreatedAt: tStale,
      })
      const persisted = await WorkspaceUserPermissionsRepository.getByWorkspaceAndUser(pool, WORKSPACE_ID, USER_ID)
      expect({ removed, status: persisted?.status }).toEqual({ removed: false, status: "active" })
    })

    test("should reject a membership event older than the removal", async () => {
      const t1 = new Date("2026-01-01T00:00:30Z")
      const tOlder = new Date("2026-01-01T00:00:00Z")
      await WorkspaceUserPermissionsRepository.markRemoved(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        eventCreatedAt: t1,
      })
      const replay = await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: WORKSPACE_ID,
        workosUserId: USER_ID,
        roleSlugs: [WORKSPACE_ROLE_SLUGS.ADMIN],
        status: "active",
        lastEventAt: tOlder,
      })
      const persisted = await WorkspaceUserPermissionsRepository.getByWorkspaceAndUser(pool, WORKSPACE_ID, USER_ID)
      expect({ replay, status: persisted?.status }).toEqual({ replay: null, status: "removed" })
    })
  })
})
