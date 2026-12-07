import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { UpdateWorkspaceSettingsInput, WorkspaceSettingKey } from "@threahq/types"
import { workspaceSettingsApi } from "@/api"
import { db, type StoredWorkspaceSettings } from "@/db"

/** Any stored settings value — the hook is key-generic, so it never sees a narrower type. */
type SettingValue = StoredWorkspaceSettings[WorkspaceSettingKey]

/**
 * Writes one key of the stored settings and returns the value it replaced, or null when no bootstrap has stored
 * settings yet.
 */
function writeStoredSetting(
  workspaceId: string,
  key: WorkspaceSettingKey,
  value: SettingValue
): Promise<{ value: SettingValue } | null> {
  return db.transaction("rw", db.workspaceMetadata, async () => {
    const settings = (await db.workspaceMetadata.get(workspaceId))?.workspaceSettings
    if (!settings) return null
    await db.workspaceMetadata.update(workspaceId, { workspaceSettings: { ...settings, [key]: value } })
    return { value: settings[key] }
  })
}

/**
 * Save one workspace setting and reflect it optimistically in the stored
 * workspace metadata — the single read path every settings surface observes,
 * and what the `workspace_settings:updated` broadcast writes to.
 *
 * The optimistic write is what makes the control feel committed without a
 * success toast (INV-63); a failure rolls the stored value back and says so.
 */
export function useWorkspaceSettingMutation<K extends keyof UpdateWorkspaceSettingsInput & WorkspaceSettingKey>(
  workspaceId: string,
  key: K,
  errorMessage: string,
  options?: {
    /** Runs after the rollback — for surfaces holding the value in local state too. */
    onError?: () => void
    /** The caller shows a failure beside the field, so no toast repeats it. */
    errorShownInPlace?: boolean
  }
) {
  const queryClient = useQueryClient()
  const scopeId = `workspace-setting:${workspaceId}:${key}`
  // A queued save has already written its optimistic value (onMutate runs before
  // the scope queue releases it), so an earlier save settling must leave the
  // stored value to it. Callbacks run while the settling mutation still counts as pending.
  const isSuperseded = () => queryClient.isMutating({ predicate: (m) => m.options.scope?.id === scopeId }) > 1

  return useMutation({
    // Writes carry the key's whole value, so they reach the server in call order:
    // a later save landing first would be overwritten by an older one.
    scope: { id: scopeId },
    mutationFn: (value: NonNullable<UpdateWorkspaceSettingsInput[K]>) =>
      workspaceSettingsApi.update(workspaceId, { [key]: value } as UpdateWorkspaceSettingsInput),
    onMutate: async (value) => ({ previous: await writeStoredSetting(workspaceId, key, value as SettingValue) }),
    onError: async (_err, _value, context) => {
      // Roll back only this key. Restoring the whole snapshot would revert any
      // other setting that changed while this save was in flight — a concurrent
      // admin's edit, or the `workspace_settings:updated` broadcast.
      if (context?.previous && !isSuperseded()) await writeStoredSetting(workspaceId, key, context.previous.value)
      options?.onError?.()
      if (!options?.errorShownInPlace) toast.error(errorMessage)
    },
    onSuccess: async (saved) => {
      // Same reason, inverted: the response is authoritative for committed state,
      // but a sibling mutation still in flight is not in it yet, so take only the
      // key this mutation owns. The broadcast reconciles the rest.
      if (isSuperseded()) return
      await writeStoredSetting(workspaceId, key, saved[key])
    },
  })
}
