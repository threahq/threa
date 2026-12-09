import { useLiveQuery } from "dexie-react-hooks"
import { db } from "@/db"

export async function setComposerTarget(workspaceId: string, host: string, scope: string): Promise<void> {
  await db.composerTarget.put({ host, workspaceId, scope })
}

export async function clearComposerTarget(workspaceId: string, host: string): Promise<void> {
  await db.composerTarget.delete([workspaceId, host])
}

export interface ComposerTargetState {
  scope: string | null
  isResolved: boolean
}

const UNRESOLVED: ComposerTargetState = { scope: null, isResolved: false }

export function useComposerTarget(workspaceId: string, host: string): ComposerTargetState {
  const row = useLiveQuery(
    async () => ({
      workspaceId,
      host,
      scope: (await db.composerTarget.get([workspaceId, host]))?.scope ?? null,
    }),
    [workspaceId, host]
  )
  if (!row || row.workspaceId !== workspaceId || row.host !== host) return UNRESOLVED
  return { scope: row.scope, isResolved: true }
}
