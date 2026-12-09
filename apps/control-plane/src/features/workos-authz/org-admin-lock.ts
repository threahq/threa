import { createHash } from "crypto"
import type { Pool } from "pg"
import { HttpError } from "@threahq/backend-common"

const LOCK_WAIT_BUDGET_MS = 10_000
const POLL_INTERVAL_MS = 100

export async function withOrganizationAdminLock<T>(
  pool: Pool,
  organizationId: string,
  fn: () => Promise<T>
): Promise<T> {
  const [key1, key2] = organizationIdToLockKeys(organizationId)
  const client = await pool.connect()
  try {
    const deadline = Date.now() + LOCK_WAIT_BUDGET_MS
    let acquired = false
    while (!acquired) {
      const result = await client.query<{ pg_try_advisory_lock: boolean }>("SELECT pg_try_advisory_lock($1, $2)", [
        key1,
        key2,
      ])
      acquired = result.rows[0]?.pg_try_advisory_lock === true
      if (!acquired) {
        if (Date.now() >= deadline) {
          throw new HttpError("Another admin operation is in progress; retry in a moment", {
            status: 503,
            code: "ADMIN_LOCK_HELD",
          })
        }
        await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
      }
    }
    try {
      return await fn()
    } finally {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [key1, key2])
    }
  } finally {
    client.release()
  }
}

function organizationIdToLockKeys(organizationId: string): [number, number] {
  const digest = createHash("sha256").update(organizationId).digest()
  return [digest.readInt32BE(0), digest.readInt32BE(4)]
}
