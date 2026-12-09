import { createDatabasePool, runMigrations, WorkosOrgServiceImpl, StubWorkosOrgService } from "@threahq/backend-common"
import path from "path"
import { loadControlPlaneConfig } from "../src/config"
import { WorkosAuthzBackfill, WORKOS_EVENT_POLLER_NAME } from "../src/features/workos-authz"
import { WorkosEventPollerLock } from "../src/lib/workos-event-poller-lock"

async function main() {
  const config = loadControlPlaneConfig()
  const pool = createDatabasePool(config.databaseUrl, { max: 4 })

  await runMigrations(pool, [path.join(import.meta.dirname, "../src/db/migrations")])

  const workosOrgService = config.useStubAuth ? new StubWorkosOrgService() : new WorkosOrgServiceImpl(config.workos)

  const lock = new WorkosEventPollerLock({
    pool,
    name: WORKOS_EVENT_POLLER_NAME,
    lockDurationMs: 10_000,
    refreshIntervalMs: 5_000,
    maxRetries: 5,
    baseBackoffMs: 1_000,
  })
  await lock.ensureRow()

  const backfill = new WorkosAuthzBackfill({ pool, workosOrgService, lock })

  try {
    const result = await backfill.run()
    console.log(
      `Backfill complete: orgsScanned=${result.orgsScanned} membershipsUpserted=${result.membershipsUpserted} membershipsRemoved=${result.membershipsRemoved}`
    )
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error("Backfill failed:", err)
  process.exit(1)
})
