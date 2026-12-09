import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import type { Pool, PoolClient } from "pg"
import { advisoryLockKey, advisoryXactLock } from "../../src/db"
import { setupEmptyTestDatabase, withTransaction } from "./setup"

let pool: Pool
let cleanup: () => Promise<void>

beforeAll(async () => {
  ;({ pool, cleanup } = await setupEmptyTestDatabase("transaction_owner"))
})

afterAll(async () => {
  await cleanup()
})

async function settings(client: PoolClient) {
  const result = await client.query<{ isolation: string; read_only: string; lock_timeout: string }>(
    `SELECT current_setting('transaction_isolation') AS isolation,
            current_setting('transaction_read_only') AS read_only,
            current_setting('lock_timeout') AS lock_timeout`
  )
  return result.rows[0]
}

describe("withTransaction options", () => {
  it("should run the callback under the requested isolation, access mode and lock timeout, scoped to the transaction", async () => {
    const inside = await withTransaction(pool, settings, {
      isolation: "repeatable read",
      readOnly: true,
      lockTimeout: "5s",
    })
    const after = await withTransaction(pool, settings)

    expect({ inside, after }).toEqual({
      inside: { isolation: "repeatable read", read_only: "on", lock_timeout: "5s" },
      after: { isolation: "read committed", read_only: "off", lock_timeout: "0" },
    })
  })

  it("should refuse a write inside a read-only transaction", async () => {
    await expect(
      withTransaction(pool, (client) => client.query("CREATE TABLE read_only_probe (id int)"), { readOnly: true })
    ).rejects.toMatchObject({ code: "25006" })
  })
})

describe("advisoryXactLock", () => {
  async function heldElsewhere(namespace: string, ...parts: string[]) {
    const result = await pool.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired",
      [advisoryLockKey(namespace, ...parts)]
    )
    return !result.rows[0]!.acquired
  }

  it("should hold the namespaced key until the transaction ends and no other key", async () => {
    const during = await withTransaction(pool, async (client) => {
      await advisoryXactLock(client, "lock_probe", "ws_1", "stream_1")
      return {
        same: await heldElsewhere("lock_probe", "ws_1", "stream_1"),
        otherPart: await heldElsewhere("lock_probe", "ws_1", "stream_2"),
        otherNamespace: await heldElsewhere("lock_probe_other", "ws_1", "stream_1"),
      }
    })

    expect({ during, after: await heldElsewhere("lock_probe", "ws_1", "stream_1") }).toEqual({
      during: { same: true, otherPart: false, otherNamespace: false },
      after: false,
    })
  })
})
