import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { resolve } from "node:path"
import { setupTestDatabase, withTestTransaction } from "./setup"
import { WorkspaceIntegrationRepository } from "../../src/features/workspace-integrations/repository"

const MIGRATION_PATH = resolve(
  import.meta.dir,
  "../../src/db/migrations/20260717120000_enqueue_github_installation_backfill.sql"
)

/**
 * A registered backfill definition is inert until a migration enqueues its
 * `backfill.plan` jobs (INV-67) — without this migration, pre-existing GitHub
 * integrations would never enter the reverse index or the CP routing table.
 * Runs the real SQL against Postgres: the enqueue's WHERE filter and delay
 * semantics can't be proven from a mock.
 */
describe("enqueue github installation backfill migration", () => {
  let pool: Pool
  let migrationSql: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    migrationSql = await Bun.file(MIGRATION_PATH).text()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("enqueues a backfill.plan job only for workspaces with a github integration", async () => {
    await withTestTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO workspace_integrations (id, workspace_id, provider, status, installed_by)
         VALUES
           ('wsi_gh1', 'ws_test_gh', 'github', 'active', 'usr_test'),
           ('wsi_slack', 'ws_test_slack', 'slack', 'active', 'usr_test')`
      )

      await client.query(migrationSql)

      const enqueued = await client.query(
        `SELECT workspace_id, queue_name, payload
         FROM queue_messages
         WHERE queue_name = 'backfill.plan'
           AND payload->>'backfillName' = 'github-installation-routes'
         ORDER BY workspace_id`
      )

      expect(enqueued.rows).toEqual([
        {
          workspace_id: "ws_test_gh",
          queue_name: "backfill.plan",
          payload: { workspaceId: "ws_test_gh", backfillName: "github-installation-routes" },
        },
      ])
    })
  })

  test("delays process_after ~10 minutes so a rolling deploy cuts over before the job runs", async () => {
    await withTestTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO workspace_integrations (id, workspace_id, provider, status, installed_by)
         VALUES ('wsi_gh_delay', 'ws_test_gh_delay', 'github', 'active', 'usr_test')`
      )

      await client.query(migrationSql)

      const enqueued = await client.query(
        `SELECT (process_after - now()) >= interval '10 minutes' AS delayed
         FROM queue_messages
         WHERE queue_name = 'backfill.plan'
           AND payload->>'backfillName' = 'github-installation-routes'
           AND workspace_id = 'ws_test_gh_delay'`
      )

      expect(enqueued.rows[0].delayed).toBe(true)
    })
  })
})

/**
 * INV-66 discipline: the compared version is produced by the repository's own
 * NOW()-writing update path and read back through the repository — never a
 * hand-crafted fixture — so the CAS is exercised against a value that actually
 * round-tripped the driver. A stale-version write must lose without touching the
 * row; the winner's write advances the version. Real Postgres because a mock
 * can't prove the `version = $expected` predicate actually gates.
 */
describe("workspace_integrations version CAS (INV-66)", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed(client: Pool | import("pg").PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO workspace_integrations (id, workspace_id, provider, status, installed_by, installation_id)
       VALUES ('wsi_ver', 'ws_ver', 'github', 'active', 'usr_test', 'A')`
    )
  }

  test("a write carrying the version read back from the repository lands and advances it", async () => {
    await withTestTransaction(pool, async (client) => {
      await seed(client)
      const before = await WorkspaceIntegrationRepository.findByWorkspaceAndProvider(client, "ws_ver", "github")
      expect(before?.version).toBe(1)

      const updated = await WorkspaceIntegrationRepository.update(
        client,
        "ws_ver",
        "github",
        "A",
        { metadata: { repositories: [{ fullName: "org/repo", private: false }] } },
        { expectedVersion: before!.version }
      )

      expect(updated?.version).toBe(2)
    })
  })

  test("a stale-version write matches 0 rows and leaves the row untouched", async () => {
    await withTestTransaction(pool, async (client) => {
      await seed(client)
      const before = await WorkspaceIntegrationRepository.findByWorkspaceAndProvider(client, "ws_ver", "github")

      // A concurrent write advances the version first (through the same path).
      const winner = await WorkspaceIntegrationRepository.update(
        client,
        "ws_ver",
        "github",
        "A",
        { metadata: { winner: true } },
        { expectedVersion: before!.version }
      )
      expect(winner?.version).toBe(2)

      // The loser still holds the pre-advance version — CAS miss, no write.
      const loser = await WorkspaceIntegrationRepository.update(
        client,
        "ws_ver",
        "github",
        "A",
        { metadata: { loser: true } },
        { expectedVersion: before!.version }
      )
      expect(loser).toBeNull()

      const current = await WorkspaceIntegrationRepository.findByWorkspaceAndProvider(client, "ws_ver", "github")
      expect(current?.version).toBe(2)
      expect(current?.metadata).toEqual({ winner: true })
    })
  })
})
