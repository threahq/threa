import { useMemo } from "react"
import { Building2 } from "@/components/icons"
import type { ConnectedWorkspace } from "@threahq/types"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { useStreamBootstrap } from "@/hooks/use-streams"
import { useOtherWorkspaces } from "@/lib/use-other-workspace"
import { useStreamFromStore } from "@/stores/stream-store"
import { streamHydrationFallback, type CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { cn } from "@/lib/utils"

const MAX_ICONS = 3

interface SharedWithBadgeProps {
  workspaceId: string
  stream: { id: string; rootStreamId?: string | null }
  className?: string
  wrap?: boolean
}

function pickConnectedWorkspaces(bootstrap: CacheReadableStreamBootstrap<"connectedWorkspaces">) {
  return bootstrap.connectedWorkspaces
}

function pickConnectedWorkspaceIds(row: { connectedWorkspaceIds?: string[] }) {
  return { ids: row.connectedWorkspaceIds }
}

function resolveConnectedWorkspaces(
  storedIds: string[] | undefined,
  fromBootstrap: ConnectedWorkspace[] | undefined,
  otherWorkspaces: ConnectedWorkspace[]
): ConnectedWorkspace[] {
  const ids = storedIds ?? fromBootstrap?.map((workspace) => workspace.id) ?? []
  return ids.flatMap((id) => {
    const workspace =
      otherWorkspaces.find((other) => other.id === id) ?? fromBootstrap?.find((connected) => connected.id === id)
    return workspace ? [workspace] : []
  })
}

function WorkspaceIconStack({ workspaces }: { workspaces: ConnectedWorkspace[] }) {
  return (
    <span className="flex shrink-0 -space-x-1">
      {workspaces.map((workspace) => (
        <WorkspaceIcon
          key={workspace.id}
          workspaceId={workspace.id}
          iconKey={workspace.iconKey}
          size={12}
          className="ring-1 ring-background"
        />
      ))}
    </span>
  )
}

export function SharedWithBadge({ workspaceId, stream, className, wrap = false }: SharedWithBadgeProps) {
  const rootStreamId = stream.rootStreamId ?? stream.id
  const storedIds = useStreamFromStore(workspaceId, rootStreamId, pickConnectedWorkspaceIds)?.ids
  const { data: fromBootstrap } = useStreamBootstrap(workspaceId, rootStreamId, {
    select: streamHydrationFallback(["connectedWorkspaces"], pickConnectedWorkspaces),
  })
  const otherWorkspaces = useOtherWorkspaces(workspaceId)
  const connectedWorkspaces = useMemo(
    () => resolveConnectedWorkspaces(storedIds, fromBootstrap, otherWorkspaces),
    [storedIds, fromBootstrap, otherWorkspaces]
  )
  if (connectedWorkspaces.length === 0) return null

  const label = `Shared with ${connectedWorkspaces.map((workspace) => workspace.name).join(", ")}`
  const iconWorkspaces = connectedWorkspaces.filter((workspace) => workspace.iconKey).slice(0, MAX_ICONS)
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground",
        !wrap && "max-w-64",
        className
      )}
      title={label}
    >
      {iconWorkspaces.length > 0 ? (
        <WorkspaceIconStack workspaces={iconWorkspaces} />
      ) : (
        <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className={cn(!wrap && "truncate")}>{label}</span>
    </span>
  )
}
