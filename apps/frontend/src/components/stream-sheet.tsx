import type { ReactNode } from "react"
import { Archive } from "lucide-react"
import { LabelableResourceTypes, StreamTypes } from "@threahq/types"
import { SidebarActionDrawer, type SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import { ScratchpadAgentSettings } from "@/components/stream-settings/agent-pill"
import { InviteActorButton, InviteBotButton } from "@/components/encryption"
import { StreamHeaderEncryptionAction } from "@/components/encryption/stream-encryption-affordance"
import { LabelStack } from "@/components/labels/label-stack"
import { SharedWithBadge } from "@/components/shared-with-badge"
import { getStreamTypeLabel } from "@/lib/streams"
import type { VirtualStream } from "@/hooks/use-stream-or-draft"

interface StreamSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  streamId: string
  stream: VirtualStream
  streamName: string
  viewSwitch?: ReactNode
  actions: SidebarActionItem[]
}

export function StreamSheet({
  open,
  onOpenChange,
  workspaceId,
  streamId,
  stream,
  streamName,
  viewSwitch,
  actions,
}: StreamSheetProps) {
  const isScratchpad = stream.type === StreamTypes.SCRATCHPAD
  const isEncrypted = !!stream.e2eEnabled
  const isArchived = stream.archivedAt != null
  const isDoc = stream.type === StreamTypes.DOC

  const header = (
    <div className="flex flex-col gap-3 px-4 pt-2 pb-3">
      <div>
        <p className="break-words text-base font-semibold text-foreground">{streamName}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{getStreamTypeLabel(stream.type)}</span>
          {(stream.type === StreamTypes.CHANNEL || stream.type === StreamTypes.THREAD) && (
            <SharedWithBadge workspaceId={workspaceId} stream={stream} wrap />
          )}
          {isArchived && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              Archived
            </span>
          )}
          <LabelStack workspaceId={workspaceId} resourceType={LabelableResourceTypes.STREAM} resourceId={streamId} />
        </div>
      </div>
      {isScratchpad && (
        <div className="rounded-xl bg-muted/40 p-3">
          <ScratchpadAgentSettings workspaceId={workspaceId} streamId={streamId} stream={stream} isDraft={false} />
          {isEncrypted && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-3">
              <InviteActorButton workspaceId={workspaceId} stream={stream} kind="enclave" />
              <InviteBotButton workspaceId={workspaceId} stream={stream} />
              <StreamHeaderEncryptionAction workspaceId={workspaceId} encrypted streamId={streamId} />
            </div>
          )}
        </div>
      )}
      {viewSwitch}
    </div>
  )

  return (
    <SidebarActionDrawer
      open={open}
      onOpenChange={onOpenChange}
      actions={actions}
      title={isDoc ? "Doc details and actions" : "Stream details and actions"}
      description={isDoc ? "Doc details and actions." : "Stream details, agent settings, and actions."}
      header={header}
    />
  )
}
