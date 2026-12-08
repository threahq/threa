import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { StubWorkosOrgService, type WorkosOrgService } from "@threahq/backend-common"
import {
  OUTBOX_AUTHZ_MEMBERSHIP_CHANGED,
  OUTBOX_AUTHZ_MEMBERSHIP_REMOVED,
  WorkosAuthzBackfill,
  WorkosAuthzRepository,
  type AuthzMembershipChangedPayload,
  type AuthzMembershipRemovedPayload,
} from "../../src/features/workos-authz"
import { WorkosEventPollerLock } from "../../src/lib/workos-event-poller-lock"
import { setupTestDatabase } from "./setup"
import { cleanupAuthzOutbox, fetchAuthzOutbox } from "./_helpers/authz-outbox"

const ORG_ID = "org_backfill_test"
const USER_A = "user_backfill_a"
const USER_B = "user_backfill_b"
const WORKSPACE_ID = "ws_backfill_test"

describe("WorkosAuthzBackfill.run", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    // Backfill scans every workspace_registry row with a non-null
    // workos_organization_id, so this test owns the entire row set for the run
    // — otherwise rows seeded by earlier e2e tests (workspace creation +
    // seedMembership) pollute `orgsScanned`/`membershipsUpserted` counters and
    // reconcile-delete cleanly-seeded mirror rows for unrelated orgs.
    await pool.query("TRUNCATE workspace_registry, workos_organization_memberships CASCADE")
    await cleanupAuthzOutbox(pool, ORG_ID)
    await pool.query(
      `INSERT INTO workspace_registry (id, name, slug, region, created_by_workos_user_id, workos_organization_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [WORKSPACE_ID, WORKSPACE_ID, "ws-backfill-test", "us-east-1", "user_test", ORG_ID]
    )
  })

  test("emits a removal event for memberships absent from the snapshot", async () => {
    // Pre-existing mirror row for a user no longer in the org.
    const observedAt = new Date("2026-01-01T00:00:00Z")
    await WorkosAuthzRepository.upsertMembershipFromBackfill(pool, {
      organizationMembershipId: "om_stale",
      workosOrganizationId: ORG_ID,
      workosUserId: USER_B,
      status: "active",
      roleSlugs: ["member"],
      observedAt,
    })

    const stub = new StubWorkosOrgService()
    stub.setOrganizationMemberships(ORG_ID, [
      {
        id: "om_a",
        organizationId: ORG_ID,
        userId: USER_A,
        status: "active",
        roleSlugs: ["admin"],
        updatedAt: new Date("2026-02-01T00:00:00Z"),
      },
    ])

    const backfill = new WorkosAuthzBackfill({ pool, workosOrgService: stub })
    const result = await backfill.run()

    expect(result.membershipsUpserted).toBe(1)
    expect(result.membershipsRemoved).toBe(1)

    const events = await fetchAuthzOutbox(pool, ORG_ID)
    const changed = events.filter((e) => e.event_type === OUTBOX_AUTHZ_MEMBERSHIP_CHANGED)
    const removed = events.filter((e) => e.event_type === OUTBOX_AUTHZ_MEMBERSHIP_REMOVED)
    expect(changed).toHaveLength(1)
    expect((changed[0]!.payload as unknown as AuthzMembershipChangedPayload).workosUserId).toBe(USER_A)
    expect(removed).toHaveLength(1)
    expect((removed[0]!.payload as unknown as AuthzMembershipRemovedPayload).workosUserId).toBe(USER_B)
  })
})

describe("WorkosAuthzBackfill last_backfill_at stamp", () => {
  const FAILING_ORG_ID = "org_backfill_failing"
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("TRUNCATE workspace_registry, workos_organization_memberships CASCADE")
    await cleanupAuthzOutbox(pool, ORG_ID)
    await pool.query(
      `INSERT INTO workspace_registry (id, name, slug, region, created_by_workos_user_id, workos_organization_id)
       VALUES ($1, $1, $2, 'us-east-1', 'user_test', $3), ($4, $4, $5, 'us-east-1', 'user_test', $6)`,
      [WORKSPACE_ID, "ws-backfill-test", ORG_ID, "ws_backfill_failing", "ws-backfill-failing", FAILING_ORG_ID]
    )
  })

  async function stampAfter(run: (backfill: WorkosAuthzBackfill) => Promise<unknown>, failOrg: boolean) {
    const name = `backfill-stamp-${crypto.randomUUID()}`
    const lock = new WorkosEventPollerLock({
      pool,
      name,
      lockDurationMs: 60_000,
      refreshIntervalMs: 10_000,
      maxRetries: 3,
      baseBackoffMs: 1_000,
    })
    await lock.ensureRow()
    const stub = new StubWorkosOrgService()
    const workosOrgService = {
      listOrganizationMemberships: async (orgId: string) => {
        if (failOrg && orgId === FAILING_ORG_ID) throw new Error("WorkOS unavailable")
        return stub.listOrganizationMemberships(orgId)
      },
    } as unknown as WorkosOrgService
    await run(new WorkosAuthzBackfill({ pool, workosOrgService, lock }))
    const row = await pool.query<{ last_backfill_at: Date | null }>(
      "SELECT last_backfill_at FROM workos_event_poller_state WHERE name = $1",
      [name]
    )
    await pool.query("DELETE FROM workos_event_poller_state WHERE name = $1", [name])
    return row.rows[0]!.last_backfill_at !== null
  }

  test("should leave last_backfill_at unset when an org fails or when only one org is re-synced", async () => {
    expect({
      failedRun: await stampAfter((backfill) => backfill.run(), true),
      singleOrg: await stampAfter((backfill) => backfill.runForOrganization(ORG_ID), false),
      cleanRun: await stampAfter((backfill) => backfill.run(), false),
    }).toEqual({ failedRun: false, singleOrg: false, cleanRun: true })
  })
})

describe("WorkosAuthzBackfill.runForOrganization", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("TRUNCATE workspace_registry, workos_organization_memberships CASCADE")
    await cleanupAuthzOutbox(pool, ORG_ID)
  })

  test("upserts memberships and emits one fan-out event per row for the targeted org only", async () => {
    const otherOrgId = "org_other_unrelated"
    // Seed a stale mirror row for an unrelated org — it must NOT be touched.
    await WorkosAuthzRepository.upsertMembershipFromBackfill(pool, {
      organizationMembershipId: "om_unrelated",
      workosOrganizationId: otherOrgId,
      workosUserId: "user_unrelated",
      status: "active",
      roleSlugs: ["member"],
      observedAt: new Date("2026-01-01T00:00:00Z"),
    })

    const stub = new StubWorkosOrgService()
    stub.setOrganizationMemberships(ORG_ID, [
      {
        id: "om_a",
        organizationId: ORG_ID,
        userId: USER_A,
        status: "active",
        roleSlugs: ["admin"],
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
    ])

    const backfill = new WorkosAuthzBackfill({ pool, workosOrgService: stub })
    const result = await backfill.runForOrganization(ORG_ID)

    expect(result.membershipsUpserted).toBe(1)
    expect(result.membershipsRemoved).toBe(0)

    const persisted = await WorkosAuthzRepository.listByOrganization(pool, ORG_ID)
    expect(persisted.map((r) => r.workos_user_id)).toEqual([USER_A])

    const unrelated = await WorkosAuthzRepository.listByOrganization(pool, otherOrgId)
    expect(unrelated.map((r) => r.workos_user_id)).toEqual(["user_unrelated"])

    const events = await fetchAuthzOutbox(pool, ORG_ID)
    expect(events).toHaveLength(1)
    expect(events[0]!.event_type).toBe(OUTBOX_AUTHZ_MEMBERSHIP_CHANGED)

    // outboxEventIds mirrors the inserted row count and serialises as
    // decimal strings so BigInt ids round-trip safely over JSON.
    expect(result.outboxEventIds).toHaveLength(1)
    expect(result.outboxEventIds[0]).toMatch(/^\d+$/)
  })
})
