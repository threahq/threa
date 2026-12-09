import { useCallback, useMemo, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import {
  type SidebarConfig,
  type SidebarBasePreset,
  type WorkspaceBootstrap,
  DEFAULT_SIDEBAR_CONFIG,
  sidebarConfigForPreset,
  normalizeSidebarConfig,
} from "@threahq/types"
import { sidebarConfigApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { useWorkspaceSidebarConfig } from "@/stores/workspace-store"
import { db } from "@/db"

export function useSidebarConfig(workspaceId: string) {
  const queryClient = useQueryClient()
  const latestMutationIdRef = useRef(0)
  const cached = useWorkspaceSidebarConfig(workspaceId)
  const config = useMemo(() => normalizeSidebarConfig(cached?.config ?? DEFAULT_SIDEBAR_CONFIG), [cached])

  const mutation = useActionMutation({
    mutationFn: (next: SidebarConfig) => sidebarConfigApi.update(workspaceId, next),
    onMutate: async (next) => {
      const mutationId = ++latestMutationIdRef.current
      await queryClient.cancelQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
      // eslint-disable-next-line threa/bootstrap-cache-read -- rollback snapshot of the entry this mutation patches
      const previousBootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
        old ? { ...old, sidebarConfig: next } : old
      )
      db.sidebarConfigs.put({ id: workspaceId, workspaceId, config: next, _cachedAt: Date.now() })

      return { previousBootstrap, previousConfig: cached, mutationId }
    },
    onError: (_err, _next, context) => {
      if (!context || context.mutationId !== latestMutationIdRef.current) return
      if (context.previousBootstrap) {
        queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), context.previousBootstrap)
      }
      if (context.previousConfig) {
        db.sidebarConfigs.put(context.previousConfig)
      } else {
        db.sidebarConfigs.delete(workspaceId)
      }
      toast.error("Failed to save sidebar layout")
    },
    showResult: (saved, _next, context) => {
      if (!context || context.mutationId !== latestMutationIdRef.current) return
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
        old ? { ...old, sidebarConfig: saved } : old
      )
    },
  })

  const setConfig = useCallback((next: SidebarConfig) => mutation.mutate(next), [mutation])
  const setBasePreset = useCallback(
    (preset: SidebarBasePreset) => mutation.mutate(sidebarConfigForPreset(preset)),
    [mutation]
  )

  return { config, setConfig, setBasePreset, isSaving: mutation.isPending }
}
