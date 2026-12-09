import Dexie, { type DBCore, type DBCoreTable, type DBCoreTransaction, type Middleware } from "dexie"
import { defaultFeatureFlagValue } from "@threahq/types"
import { NO_CAPTURE, getPerfCapture, type PerfCaptureLike } from "@/lib/perf/capture"
import { isSqliteMarksStore } from "./sqlite-mirror/marks"

const DEVICE_ONLY_STORES: ReadonlySet<string> = new Set([
  "pendingMessages",
  "pendingOperations",
  "drafts",
  "draftScratchpads",
  "uploadJobs",
  "docStates",
  "e2eDeviceKeys",
  "cacheOwnership",
])

let relaxedDurability = defaultFeatureFlagValue("idbRelaxedDurability") === "on"

export function setIdbRelaxedDurability(enabled: boolean): void {
  relaxedDurability = enabled
}

const READ_ONLY_STORES = "threaReadOnlyStores"
type ReadOnlyZone = { env?: unknown; [READ_ONLY_STORES]?: ReadonlySet<string> }
const dexieZones = Dexie.Promise as unknown as {
  PSD: ReadOnlyZone
  newPSD: <T>(fn: () => T, props: ReadOnlyZone) => T
}

export function readingOnly<T>(stores: readonly string[], open: () => Promise<T>): Promise<T> {
  return dexieZones.newPSD(open, { env: dexieZones.PSD.env, [READ_ONLY_STORES]: new Set(stores) })
}

function transactionDurability(
  stores: readonly string[],
  mode: "readonly" | "readwrite",
  relaxed: boolean,
  readOnly: ReadonlySet<string> | undefined
): "relaxed" | undefined {
  if (!relaxed || mode !== "readwrite") return undefined
  return stores.some((store) => DEVICE_ONLY_STORES.has(store) && !readOnly?.has(store)) ? undefined : "relaxed"
}

interface ObservedTransaction {
  createdAt: number
  firstSettledAt: number | null
  lastSettledAt: number | null
}

const MIN_RECORDED_MS = 30

function storeMask(storeOrder: readonly string[], stores: readonly string[]): number {
  let mask = 0
  for (const store of stores) {
    const bit = storeOrder.indexOf(store)
    if (bit >= 0 && bit < 53) mask += 2 ** bit
  }
  return mask
}

function observe(
  tx: DBCoreTransaction,
  stores: readonly string[],
  mode: "readonly" | "readwrite",
  storeOrder: readonly string[],
  capture: PerfCaptureLike,
  observed: WeakMap<DBCoreTransaction, ObservedTransaction>
): void {
  const target = tx as unknown as IDBTransaction
  const state: ObservedTransaction = { createdAt: performance.now(), firstSettledAt: null, lastSettledAt: null }
  observed.set(tx, state)
  const finish = (event: Event) => {
    const endedAt = performance.now()
    const lifetime = endedAt - state.createdAt
    if (lifetime < MIN_RECORDED_MS) return
    capture.mark("idb.txStores", storeMask(storeOrder, stores))
    if (mode === "readwrite") {
      capture.mark("idb.writeTx", lifetime)
      if (event.type === "complete" && state.lastSettledAt !== null)
        capture.mark("idb.writeTxCommit", endedAt - state.lastSettledAt)
    } else {
      capture.mark("idb.readTx", lifetime)
      if (state.firstSettledAt !== null) capture.mark("idb.readTxWait", state.firstSettledAt - state.createdAt)
    }
  }
  target.addEventListener("complete", finish, { once: true })
  target.addEventListener("abort", finish, { once: true })
}

function settle(observed: WeakMap<DBCoreTransaction, ObservedTransaction>, tx: DBCoreTransaction): void {
  const state = observed.get(tx)
  if (!state) return
  const at = performance.now()
  state.firstSettledAt ??= at
  state.lastSettledAt = at
}

function trackRequests(
  table: DBCoreTable,
  observed: WeakMap<DBCoreTransaction, ObservedTransaction>,
  readOnly: WeakMap<DBCoreTransaction, ReadonlySet<string>>
): DBCoreTable {
  const track =
    <R extends { trans: DBCoreTransaction }, T>(call: (req: R) => Promise<T>) =>
    (req: R): Promise<T> => {
      const result = call(req)
      return observed.has(req.trans) ? result.finally(() => settle(observed, req.trans)) : result
    }
  return {
    ...table,
    mutate: track((req) =>
      readOnly.get(req.trans)?.has(table.name)
        ? Promise.reject(new Error(`${table.name} was declared read-only in this transaction`))
        : table.mutate(req)
    ),
    get: track((req) => table.get(req)),
    getMany: track((req) => table.getMany(req)),
    query: track((req) => table.query(req)),
    openCursor: track((req) => table.openCursor(req)),
    count: track((req) => table.count(req)),
  }
}

export const transactionMiddleware: Middleware<DBCore> = {
  stack: "dbcore",
  name: "threaTransactions",
  create(down) {
    const storeOrder = down.schema.tables
      .map((table) => table.name)
      .filter((name) => !isSqliteMarksStore(name))
      .sort()
    const observed = new WeakMap<DBCoreTransaction, ObservedTransaction>()
    const readOnly = new WeakMap<DBCoreTransaction, ReadonlySet<string>>()
    return {
      transaction(stores, mode, options) {
        const declared = dexieZones.PSD[READ_ONLY_STORES]
        const durability = transactionDurability(stores, mode, relaxedDurability, declared)
        const tx = down.transaction(stores, mode, durability ? { ...options, durability } : options)
        if (declared) readOnly.set(tx, declared)
        const capture = getPerfCapture()
        if (capture !== NO_CAPTURE) observe(tx, stores, mode, storeOrder, capture, observed)
        return tx
      },
      table(name) {
        return trackRequests(down.table(name), observed, readOnly)
      },
    }
  },
}
