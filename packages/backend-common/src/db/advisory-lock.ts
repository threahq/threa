import type { Querier } from "./index"

declare const advisoryLockKeyBrand: unique symbol

export type AdvisoryLockKey = string & { readonly [advisoryLockKeyBrand]: true }

export function advisoryLockKey(namespace: string, ...parts: string[]): AdvisoryLockKey {
  if (!namespace || parts.length === 0) {
    throw new Error("An advisory lock key needs a namespace and at least one part")
  }
  return [namespace, ...parts].join(":") as AdvisoryLockKey
}

export async function advisoryXactLockKeys(db: Querier, keys: AdvisoryLockKey[]): Promise<void> {
  for (const key of [...new Set(keys)].sort()) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key])
  }
}

export function advisoryXactLock(db: Querier, namespace: string, ...parts: string[]): Promise<void> {
  return advisoryXactLockKeys(db, [advisoryLockKey(namespace, ...parts)])
}
