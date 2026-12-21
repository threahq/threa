import { Bell, Link2Off, Lock } from "@/components/icons"
import {
  StreamReadOnlyReasons,
  StreamTypes,
  isOpenVisibility,
  streamTypeCapabilities,
  type Stream,
  type StreamMember,
} from "@threahq/types"
import { GUEST_DM_READ_ONLY_REASON } from "@/lib/guest-dm-policy"
import {
  ARCHIVED_REASON,
  ROOT_ARCHIVED_REASON,
  type ComposerDisabledReason,
} from "@/components/composer/composer-disabled-notice"
import { useGuestDmOpen } from "@/lib/use-guest-dm-open"
import { findDmPeerUserId, streamBareName } from "@/lib/streams"
import { useWorkspaceDmPeers } from "@/stores/workspace-store"
import { JoinChannelBar } from "./join-channel-bar"
import { MessageInput } from "./message-input"

export type StreamComposerStream = Pick<
  Stream,
  | "type"
  | "visibility"
  | "archivedAt"
  | "disconnectedAt"
  | "rootStreamId"
  | "slug"
  | "displayName"
  | "originWorkspaceId"
>

interface StreamComposerProps {
  workspaceId: string
  streamId: string
  stream: StreamComposerStream | undefined
  isMember: boolean
  membershipResolved: boolean
  ancestorArchived: boolean
  onJoined: (membership: StreamMember) => void
  autoFocus?: boolean
  onComposerHeightChange?: (px: number, opts: { initial: boolean }) => void
  onMobileTypingChange?: (typing: boolean) => void
  onSent?: () => void
}

export function StreamComposer({
  workspaceId,
  streamId,
  stream,
  isMember,
  membershipResolved,
  ancestorArchived,
  onJoined,
  autoFocus,
  onComposerHeightChange,
  onMobileTypingChange,
  onSent,
}: StreamComposerProps) {
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const guestDmOpen = useGuestDmOpen(workspaceId)
  const dmPeerUserId = findDmPeerUserId(stream?.rootStreamId ?? streamId, dmPeers)
  const isGuestDmClosed = dmPeerUserId !== undefined && !guestDmOpen([dmPeerUserId])
  const isOpenChannel = !!stream && stream.type === StreamTypes.CHANNEL && isOpenVisibility(stream.visibility)

  if (membershipResolved && !isMember && isOpenChannel) {
    return (
      <div className="absolute inset-x-0 bottom-0 z-10">
        <JoinChannelBar
          workspaceId={workspaceId}
          streamId={streamId}
          streamName={streamBareName(stream) ?? ""}
          onJoined={onJoined}
          onHeightChange={onComposerHeightChange}
        />
      </div>
    )
  }

  let disabledReason: ComposerDisabledReason | undefined
  if (stream && streamTypeCapabilities(stream.type).messagesReadOnly === StreamReadOnlyReasons.SYSTEM_STREAM) {
    disabledReason = { text: "System notifications are read only", icon: Bell }
  } else if (stream?.archivedAt) {
    disabledReason = ARCHIVED_REASON
  } else if (ancestorArchived) {
    disabledReason = ROOT_ARCHIVED_REASON
  } else if (stream?.disconnectedAt) {
    disabledReason = {
      text: "No longer shared with your workspace, so you can read but not reply",
      icon: Link2Off,
    }
  } else if (isGuestDmClosed) {
    disabledReason = { text: GUEST_DM_READ_ONLY_REASON, icon: Lock }
  }

  return (
    <MessageInput
      workspaceId={workspaceId}
      streamId={streamId}
      disabled={disabledReason !== undefined}
      disabledReason={disabledReason}
      sharedCopy={!!stream?.originWorkspaceId}
      autoFocus={autoFocus}
      onComposerHeightChange={onComposerHeightChange}
      onMobileTypingChange={onMobileTypingChange}
      onSent={onSent}
    />
  )
}
