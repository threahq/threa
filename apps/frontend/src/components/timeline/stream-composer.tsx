import {
  StreamReadOnlyReasons,
  StreamTypes,
  isOpenVisibility,
  streamTypeCapabilities,
  type Stream,
  type StreamMember,
} from "@threahq/types"
import { GUEST_DM_READ_ONLY_REASON } from "@/lib/guest-dm-policy"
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

  let disabledReason: string | undefined
  if (stream && streamTypeCapabilities(stream.type).messagesReadOnly === StreamReadOnlyReasons.SYSTEM_STREAM) {
    disabledReason = "System notifications are read-only."
  } else if (stream?.archivedAt) {
    disabledReason = "This thread has been sealed in the labyrinth. It can be read but not extended."
  } else if (ancestorArchived) {
    disabledReason = "The stream this thread belongs to has been archived. It can be read but not extended."
  } else if (stream?.disconnectedAt) {
    disabledReason = "This conversation is no longer shared with your workspace. It can be read but not extended."
  } else if (isGuestDmClosed) {
    disabledReason = GUEST_DM_READ_ONLY_REASON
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
