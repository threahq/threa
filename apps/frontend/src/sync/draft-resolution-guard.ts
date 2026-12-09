import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

const scopeResolveSeq = new Map<string, number>()

export function recordScopeResolved(workspaceId: string, scope: string): void {
  const key = workspaceScopedKey(workspaceId, scope)
  scopeResolveSeq.set(key, (scopeResolveSeq.get(key) ?? 0) + 1)
}

export function getScopeResolveSeq(workspaceId: string, scope: string): number {
  return scopeResolveSeq.get(workspaceScopedKey(workspaceId, scope)) ?? 0
}

const ECHO_TTL_MS = 60_000

const draftResolvedVersion = new Map<string, { version: number; expiresAt: number }>()

export function markDraftResolved(draftId: string, version: number): void {
  draftResolvedVersion.set(draftId, { version, expiresAt: Date.now() + ECHO_TTL_MS })
}

export function wasDraftResolvedLocally(draftId: string): boolean {
  const rec = draftResolvedVersion.get(draftId)
  if (rec === undefined) return false
  if (rec.expiresAt <= Date.now()) {
    draftResolvedVersion.delete(draftId)
    return false
  }
  return true
}

export function isResolvedDraftEcho(draftId: string, version: number): boolean {
  const rec = draftResolvedVersion.get(draftId)
  if (rec === undefined) return false
  if (rec.expiresAt <= Date.now()) {
    draftResolvedVersion.delete(draftId)
    return false
  }
  return version <= rec.version
}

const migratedDraftIds = new Map<string, string>()

export function markDraftMigrated(oldId: string, newId: string): void {
  if (oldId === newId) return
  migratedDraftIds.set(oldId, newId)
}

export function resolveMigratedDraftId(draftId: string): string {
  let current = draftId
  for (let hops = 0; hops <= migratedDraftIds.size; hops++) {
    const next = migratedDraftIds.get(current)
    if (next === undefined) return current
    current = next
  }
  return current
}

export function resetDraftResolutionGuard(): void {
  scopeResolveSeq.clear()
  draftResolvedVersion.clear()
  migratedDraftIds.clear()
}
