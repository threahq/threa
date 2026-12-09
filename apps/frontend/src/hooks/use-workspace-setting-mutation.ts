import { useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import type { UpdateWorkspaceSettingsInput, WorkspaceBootstrap, WorkspaceSettings } from "@threahq/types"
import { workspaceSettingsApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"

type SettingValue = WorkspaceSettings[keyof UpdateWorkspaceSettingsInput & keyof WorkspaceSettings]

export function useWorkspaceSettingMutation<K extends keyof UpdateWorkspaceSettingsInput>(
  workspaceId: string,
  key: K,
  errorMessage: string,
  options?: {
    onError?: () => void
    errorShownInPlace?: boolean
  }
) {
  const queryClient = useQueryClient()
  const scopeId = `workspace-setting:${workspaceId}:${key}`
  const isSuperseded = () => queryClient.isMutating({ predicate: (m) => m.options.scope?.id === scopeId }) > 1

  return useActionMutation({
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
      if (isSuperseded()) return
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
        old?.workspaceSettings
          ? { ...old, workspaceSettings: { ...old.workspaceSettings, [key]: saved[key as keyof WorkspaceSettings] } }
          : old
      )
    },
  })
}
