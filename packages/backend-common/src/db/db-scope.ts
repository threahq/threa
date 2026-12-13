import { AsyncLocalStorage } from "node:async_hooks"

type DbScope = { kind: "workspace"; workspaceId: string } | { kind: "system" }

const dbScope = new AsyncLocalStorage<DbScope>()

export function withWorkspaceScope<T>(workspaceId: string, fn: () => T): T {
  if (!workspaceId) throw new Error("withWorkspaceScope needs a workspace id")
  return dbScope.run({ kind: "workspace", workspaceId }, fn)
}

export function withSystemScope<T>(fn: () => T): T {
  return dbScope.run({ kind: "system" }, fn)
}

export function workspaceIdOf(value: unknown): string | null {
  if (value === null || typeof value !== "object") return null
  const workspaceId = (value as Record<string, unknown>).workspaceId
  return typeof workspaceId === "string" && workspaceId !== "" ? workspaceId : null
}

export function currentDbScope(): DbScope | undefined {
  return dbScope.getStore()
}
