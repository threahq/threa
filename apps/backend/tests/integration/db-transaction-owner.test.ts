import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import type { Pool, PoolClient } from "pg"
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
