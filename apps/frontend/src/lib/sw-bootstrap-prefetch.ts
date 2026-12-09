import { ACCOUNT_ASSERTION_HEADER } from "@threahq/types"
import type { ThreaDatabase } from "../db/database"
import { SW_MSG_PREFETCH_INBOX } from "./sw-messages"
import { appendPrefetch, type PrefetchPayload } from "../db/prefetch-inbox"
import { applyPrefetch } from "./sw-prefetch-inbox"

export const PUSH_BOOTSTRAP_CACHE = "push-bootstrap"

export const PENDING_SYNC_CACHE = "pending-sync"

export const BOOTSTRAP_SYNC_TAG = "threa-bootstrap-refresh"

export const PENDING_SYNC_KEY = `/_sync/${BOOTSTRAP_SYNC_TAG}`

export const WORKSPACE_BOOTSTRAP_PATH_RE = /^\/api\/workspaces\/[^/]+\/bootstrap$/

export const BOOTSTRAP_FRESH_PARAM = "fresh"

export const BOOTSTRAP_ACCOUNT_PARAM = "account"

function bootstrapCacheKey(url: string, workosUserId: string): string {
  const parsed = new URL(url)
  parsed.searchParams.delete(BOOTSTRAP_FRESH_PARAM)
  parsed.searchParams.set(BOOTSTRAP_ACCOUNT_PARAM, workosUserId)
  return parsed.toString()
}

export async function respondToBootstrapRequest(
  request: Request,
  cache: Cache,
  fetchImpl: (request: Request) => Promise<Response>
): Promise<Response> {
  const owner = new URL(request.url).searchParams.get(BOOTSTRAP_ACCOUNT_PARAM)
  if (!owner) return fetchImpl(request)

  const key = bootstrapCacheKey(request.url, owner)
  if (request.cache === "no-store" || new URL(request.url).searchParams.has(BOOTSTRAP_FRESH_PARAM)) {
    await cache.delete(key)
    return fetchImpl(request)
  }
  const cached = await cache.match(key)
  if (cached) {
    void cache.delete(key)
    return cached
  }
  return fetchImpl(request)
}

export async function pruneUnownedBootstrapSnapshots(cache: Cache): Promise<void> {
  for (const request of await cache.keys()) {
    if (!new URL(request.url).searchParams.has(BOOTSTRAP_ACCOUNT_PARAM)) await cache.delete(request)
  }
}

export interface BootstrapSyncTarget {
  workspaceId: string
  streamId: string | null
  messageId: string | null
  workosUserId: string | null
}

const accountDbs = new Map<string, ThreaDatabase>()

async function openAccountDb(workosUserId: string): Promise<ThreaDatabase> {
  const { ThreaDatabase: Database, accountDbName } = await import("../db/database")
  const name = accountDbName(workosUserId)
  let inst = accountDbs.get(name)
  if (!inst) {
    inst = new Database(name, workosUserId)
    accountDbs.set(name, inst)
  }
  return inst
}

function prefetchInit(workosUserId: string): RequestInit {
  return { credentials: "include", headers: { [ACCOUNT_ASSERTION_HEADER]: workosUserId } }
}

export interface PrefetchStore {
  sqliteCapable: boolean
  appendPrefetch(dbName: string, payload: PrefetchPayload): Promise<void>
  writeNative(workosUserId: string, payload: PrefetchPayload): Promise<void>
  announce(dbName: string): Promise<void>
}

interface WindowClients {
  clients?: {
    matchAll(options: {
      type: "window"
      includeUncontrolled: boolean
    }): Promise<Array<{ postMessage(m: unknown): void }>>
  }
}

export function browserPrefetchStore(): PrefetchStore {
  return {
    sqliteCapable: typeof navigator !== "undefined" && navigator.locks !== undefined,
    appendPrefetch,
    writeNative: async (workosUserId, payload) => applyPrefetch(await openAccountDb(workosUserId), payload),
    announce: async (dbName) => {
      const windows = await (self as unknown as WindowClients).clients?.matchAll({
        type: "window",
        includeUncontrolled: true,
      })
      for (const client of windows ?? []) client.postMessage({ type: SW_MSG_PREFETCH_INBOX, dbName })
    },
  }
}

export async function storePrefetch(
  workosUserId: string,
  payload: PrefetchPayload,
  store: PrefetchStore
): Promise<void> {
  if (!store.sqliteCapable) return store.writeNative(workosUserId, payload)
  const { accountDbName } = await import("../db/database")
  const dbName = accountDbName(workosUserId)
  await store.appendPrefetch(dbName, payload)
  await store.announce(dbName)
}

async function prefetchEventsAround(
  workosUserId: string,
  workspaceId: string,
  streamId: string,
  messageId: string,
  store: PrefetchStore
): Promise<void> {
  try {
    const url = `/api/workspaces/${workspaceId}/streams/${streamId}/events/around?messageId=${messageId}&limit=30`
    const response = await fetch(url, prefetchInit(workosUserId))
    if (!response.ok) return

    const body = await response.json()
    const around = body.data ?? body
    if (!(around?.events?.length > 0)) return
    await storePrefetch(
      workosUserId,
      { kind: "eventsAround", workspaceId, streamId, fetchedAt: Date.now(), around },
      store
    )
  } catch {}
}

async function prefetchStreamBootstrap(
  workosUserId: string,
  workspaceId: string,
  streamId: string,
  store: PrefetchStore
): Promise<void> {
  const url = `/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`
  const response = await fetch(url, prefetchInit(workosUserId))
  if (!response.ok) return

  try {
    const body = await response.json()
    const bootstrap = body.data ?? body
    if (!bootstrap?.events?.length) return
    await storePrefetch(
      workosUserId,
      { kind: "streamBootstrap", workspaceId, streamId, fetchedAt: Date.now(), bootstrap },
      store
    )
  } catch {}
}

async function prefetchWorkspaceBootstrap(workosUserId: string, workspaceId: string): Promise<void> {
  const url = `/api/workspaces/${workspaceId}/bootstrap`
  const response = await fetch(url, prefetchInit(workosUserId))
  if (!response.ok) return
  const cache = await caches.open(PUSH_BOOTSTRAP_CACHE)
  await cache.put(bootstrapCacheKey(new URL(url, self.location.origin).toString(), workosUserId), response)
}

export async function resolveCredentialOwner(): Promise<string | null> {
  try {
    const response = await fetch("/api/auth/me", { credentials: "include" })
    if (!response.ok) return null
    const user = (await response.json()) as { id?: unknown }
    return typeof user?.id === "string" ? user.id : null
  } catch {
    return null
  }
}

export async function runBootstrapSync(
  target: BootstrapSyncTarget,
  store: PrefetchStore = browserPrefetchStore()
): Promise<void> {
  if (!target.workosUserId) return
  if ((await resolveCredentialOwner()) !== target.workosUserId) return

  if (target.streamId) {
    await prefetchStreamBootstrap(target.workosUserId, target.workspaceId, target.streamId, store)
    if (target.messageId) {
      await prefetchEventsAround(target.workosUserId, target.workspaceId, target.streamId, target.messageId, store)
    }
  }
  await prefetchWorkspaceBootstrap(target.workosUserId, target.workspaceId)
}

export async function queueBootstrapSync(
  target: BootstrapSyncTarget,
  registration: ServiceWorkerRegistration
): Promise<void> {
  const cache = await caches.open(PENDING_SYNC_CACHE)
  await cache.put(
    PENDING_SYNC_KEY,
    new Response(JSON.stringify(target), { headers: { "Content-Type": "application/json" } })
  )

  const reg = registration as ServiceWorkerRegistration & {
    sync?: { register: (tag: string) => Promise<void> }
  }
  if (reg.sync) {
    try {
      await reg.sync.register(BOOTSTRAP_SYNC_TAG)
      return
    } catch {}
  }

  try {
    await runBootstrapSync(target)
  } finally {
    void caches.open(PENDING_SYNC_CACHE).then((c) => c.delete(PENDING_SYNC_KEY))
  }
}

export function parsePersistedSyncTarget(raw: unknown): BootstrapSyncTarget | null {
  if (typeof raw !== "object" || raw === null) return null
  const t = raw as Partial<BootstrapSyncTarget>
  if (typeof t.workspaceId !== "string") return null
  if (t.streamId != null && typeof t.streamId !== "string") return null
  if (t.messageId != null && typeof t.messageId !== "string") return null
  if (t.workosUserId != null && typeof t.workosUserId !== "string") return null
  return {
    workspaceId: t.workspaceId,
    streamId: t.streamId ?? null,
    messageId: t.messageId ?? null,
    workosUserId: t.workosUserId ?? null,
  }
}
