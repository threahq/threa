import { useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import type { UpdateWorkspaceSettingsInput, WorkspaceBootstrap, WorkspaceSettings } from "@threahq/types"
import { workspaceSettingsApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"

/** Any stored settings value — the hook is key-generic, so it never sees a narrower type. */
type SettingValue = WorkspaceSettings[keyof UpdateWorkspaceSettingsInput & keyof WorkspaceSettings]

/**
 * Save one workspace setting and reflect it optimistically in the bootstrap
 * cache — the single read path every settings surface observes, and what the
 * `workspace_settings:updated` broadcast writes to.
 *
 * The optimistic write is what makes the control feel committed without a
 * success toast (INV-63); a failure rolls the cache back and says so.
 */
export function useWorkspaceSettingMutation<K extends keyof UpdateWorkspaceSettingsInput>(
  workspaceId: string,
  key: K,
  errorMessage: string,
  options?: {
    /** Runs after the cache rollback — for surfaces holding the value in local state too. */
    onError?: () => void
    /** The caller shows a failure beside the field, so no toast repeats it. */
    errorShownInPlace?: boolean
  }
) {
  const queryClient = useQueryClient()
  const scopeId = `workspace-setting:${workspaceId}:${key}`
  // A queued save has already written its optimistic value (onMutate runs before
  // the scope queue releases it), so an earlier save settling must leave the
  // cache to it. Callbacks run while the settling mutation still counts as pending.
  const isSuperseded = () => queryClient.isMutating({ predicate: (m) => m.options.scope?.id === scopeId }) > 1

  return useActionMutation({
    // Writes carry the key's whole value, so they reach the server in call order:
    // a later save landing first would be overwritten by an older one.
    scope: { id: scopeId },
    mutationFn: (value: NonNullable<UpdateWorkspaceSettingsInput[K]>) =>
      workspaceSettingsApi.update(workspaceId, { [key]: value } as UpdateWorkspaceSettingsInput),
    onMutate: async (value) => {
      await queryClient.cancelQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
      let previous: { value: SettingValue } | null = null
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old?.workspaceSettings) return old
        previous = { value: (old.workspaceSettings as unknown as Record<string, SettingValue>)[key] }
        return { ...old, workspaceSettings: { ...old.workspaceSettings, [key]: value } }
      })
      return { previous: previous as { value: SettingValue } | null }
    },
    onError: (_err, _value, context) => {
      // Roll back only this key. Restoring the whole snapshot would revert any
      // other setting that changed while this save was in flight — a concurrent
      // admin's edit, or the `workspace_settings:updated` broadcast.
      if (context?.previous && !isSuperseded()) {
        const restored = context.previous.value
        queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
          old?.workspaceSettings ? { ...old, workspaceSettings: { ...old.workspaceSettings, [key]: restored } } : old
        )
      }
      options?.onError?.()
      if (!options?.errorShownInPlace) toast.error(errorMessage)
    },
    showResult: (saved) => {
      // Same reason, inverted: the response is authoritative for committed state,
      // but a sibling mutation still in flight is not in it yet, so take only the
      // key this mutation owns. The broadcast reconciles the rest.
      if (isSuperseded()) return
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
        old?.workspaceSettings
          ? { ...old, workspaceSettings: { ...old.workspaceSettings, [key]: saved[key as keyof WorkspaceSettings] } }
          : old
      )
    },
  })
}
