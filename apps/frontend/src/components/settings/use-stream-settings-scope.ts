import { useMemo } from "react"
import { useIsFetching } from "@tanstack/react-query"
import { useMatch } from "react-router-dom"
import { WORKSPACE_PERMISSION_SCOPES, type StreamType } from "@threahq/types"
import { useFeatureFlag, isDraftId } from "@/hooks"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { useStreamName } from "@/hooks/use-stream-name"
import { streamKeys } from "@/hooks/use-streams"
import { useViewerPermissions } from "@/hooks/use-workspaces"
import { hasPermission } from "@/lib/permissions"
import { streamLabel } from "@/lib/streams"
import { useStreamFromStore } from "@/stores/stream-store"
import { useWorkspaceStreamsLoaded, type CachedStream } from "@/stores/workspace-store"
import { STREAM_SETTINGS_TABS, type StreamSettingsTab } from "@/contexts/settings-context"
import { streamSettingsTabs } from "./settings-registry"

export interface StreamSettingsScope {
  streamId: string
  name: string
  type: StreamType
  tabs: readonly StreamSettingsTab[]
}

const pickShape = (row: Pick<CachedStream, "type" | "parentStreamId">) => ({
  type: row.type,
  parentStreamId: row.parentStreamId,
})

export function useRouteStreamId(): string | null {
  const streamId = useMatch("/w/:workspaceId/s/:streamId/*")?.params.streamId ?? null
  return streamId && !isDraftId(streamId) ? streamId : null
}

export function useCanConnectStreams(workspaceId: string): boolean {
  const permissions = useViewerPermissions(workspaceId)
  return (
    useFeatureFlag(workspaceId, "streamConnections") === "on" &&
    hasPermission(permissions, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
  )
}

export function useAnyStreamSettingsTabs(workspaceId: string): readonly StreamSettingsTab[] {
  const canConnect = useCanConnectStreams(workspaceId)
  return useMemo(() => STREAM_SETTINGS_TABS.filter((tab) => tab !== "connect" || canConnect), [canConnect])
}

export function useStreamSettingsScope(
  workspaceId: string,
  currentStreamId: string | null | undefined
): StreamSettingsScope | null {
  const streamId = currentStreamId && !isDraftId(currentStreamId) ? currentStreamId : undefined
  const stored = useStreamFromStore(workspaceId, streamId, pickShape)
  const bootstrapStream = useCachedStreamBootstrap(workspaceId, streamId, streamHydrationFallback(["stream"]))?.stream
  const shape = stored ?? (bootstrapStream ? pickShape(bootstrapStream) : undefined)
  const storedName = useStreamName(workspaceId, streamId ?? "")
  const name = storedName ?? (bootstrapStream ? streamLabel(bootstrapStream) : null)
  const canConnect = useCanConnectStreams(workspaceId)
  const type = shape?.type
  const parentStreamId = shape?.parentStreamId ?? null
  return useMemo(() => {
    if (!streamId || !type) return null
    return {
      streamId,
      name: name ?? "This stream",
      type,
      tabs: streamSettingsTabs({ type, parentStreamId }, canConnect),
    }
  }, [streamId, name, type, parentStreamId, canConnect])
}

export function useStreamSettingsScopeLoading(workspaceId: string, streamId: string | null): boolean {
  const streamsLoaded = useWorkspaceStreamsLoaded(workspaceId)
  const bootstrapFetches = useIsFetching({ queryKey: streamKeys.bootstrap(workspaceId, streamId ?? "") })
  return streamId !== null && (!streamsLoaded || bootstrapFetches > 0)
}
