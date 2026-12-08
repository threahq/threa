import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { WorkosAuthzRepository } from "../../src/features/workos-authz"
import { setupTestDatabase } from "./setup"

describe("WorkosAuthzRepository", () => {
  let pool: Pool
  const orgId = "org_test_authz_repo"
  const userId = "user_test_authz_repo"

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM workos_organization_memberships WHERE workos_organization_id = $1", [orgId])
  })

  describe("upsertMembershipFromEvent", () => {
    test("rejects a stale event with last_event_at older than persisted state (INV-20)", async () => {
      const t1 = new Date("2026-01-01T00:00:10Z")
      const t0 = new Date("2026-01-01T00:00:00Z")

      await WorkosAuthzRepository.upsertMembershipFromEvent(pool, {
        organizationMembershipId: "om_1",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "active",
        roleSlugs: ["admin"],
        eventId: "event_02",
        eventCreatedAt: t1,
      })

      const stale = await WorkosAuthzRepository.upsertMembershipFromEvent(pool, {
        organizationMembershipId: "om_1",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "active",
        roleSlugs: ["member"],
        eventId: "event_01",
        eventCreatedAt: t0,
      })

      expect(stale).toBeNull()

      const persisted = await WorkosAuthzRepository.getByOrgAndUser(pool, orgId, userId)
      expect(persisted!.role_slugs).toEqual(["admin"])
      expect(persisted!.last_event_id).toBe("event_02")
    })
  })

  describe("upsertMembershipFromBackfill", () => {
    test("overwrites existing rows unconditionally even if observedAt is older than last_event_at", async () => {
      const tEvent = new Date("2026-02-01T00:00:00Z")
      const tBackfill = new Date("2026-01-01T00:00:00Z") // older than persisted event

      await WorkosAuthzRepository.upsertMembershipFromEvent(pool, {
        organizationMembershipId: "om_1",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "active",
        roleSlugs: ["admin"],
        eventId: "event_99",
        eventCreatedAt: tEvent,
      })

      const row = await WorkosAuthzRepository.upsertMembershipFromBackfill(pool, {
        organizationMembershipId: "om_1",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "inactive",
        roleSlugs: ["member"],
        observedAt: tBackfill,
      })

      expect(row.status).toBe("inactive")
      expect(row.role_slugs).toEqual(["member"])
      expect(row.last_event_id).toBeNull()
      expect(row.last_event_at.toISOString()).toBe(tBackfill.toISOString())
    })
  })

  describe("deleteMembership", () => {
    test("ignores stale delete events (INV-20)", async () => {
      const t0 = new Date("2026-01-01T00:00:00Z")
      const tEvent = new Date("2026-01-01T00:00:10Z")
      const tStaleDelete = new Date("2026-01-01T00:00:05Z") // between t0 and tEvent

      await WorkosAuthzRepository.upsertMembershipFromEvent(pool, {
        organizationMembershipId: "om_1",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "active",
        roleSlugs: ["admin"],
        eventId: "event_02",
        eventCreatedAt: tEvent,
      })

      const deleted = await WorkosAuthzRepository.deleteMembership(pool, {
        workosOrganizationId: orgId,
        workosUserId: userId,
        eventCreatedAt: tStaleDelete,
      })

      expect(deleted).toBe(false)
      const stillThere = await WorkosAuthzRepository.getByOrgAndUser(pool, orgId, userId)
      expect(stillThere).not.toBeNull()
      expect(stillThere!.role_slugs).toEqual(["admin"])

      // sanity: t0 was overwritten by tEvent
      void t0
    })
  })

  describe("reconcileOrganizationSnapshotReturning", () => {
    test("preserves rows the poller wrote after the snapshot was taken", async () => {
      const observedAt = new Date("2026-01-01T00:00:00Z")
      const tFreshEvent = new Date("2026-01-01T00:00:30Z")

      // Membership added by a concurrent event AFTER the backfill snapshot.
      await WorkosAuthzRepository.upsertMembershipFromEvent(pool, {
        organizationMembershipId: "om_new",
        workosOrganizationId: orgId,
        workosUserId: userId,
        status: "active",
        roleSlugs: ["member"],
        eventId: "event_post_snapshot",
        eventCreatedAt: tFreshEvent,
      })

      const removed = await WorkosAuthzRepository.reconcileOrganizationSnapshotReturning(pool, {
        workosOrganizationId: orgId,
        snapshotMembershipIds: [],
        observedAt,
      })

      expect(removed).toEqual([])
      expect(await WorkosAuthzRepository.getByOrgAndUser(pool, orgId, userId)).not.toBeNull()
    })
  })
})
