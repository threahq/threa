import { useMemo, type ComponentType } from "react"
import { ChannelIcon, MessageSquare, Lock, Globe } from "@/components/icons"
import { useLiveQuery } from "dexie-react-hooks"
import type { MessageLinkPreviewData } from "@threahq/types"
import { db } from "@/db"
import { useResolvedInAppLink } from "@/components/timeline/in-app-link-preview-card"
import { useActors } from "@/hooks/use-actors"
import { useCurrentWorkspaceUserId } from "@/hooks/use-current-workspace-user-id"
import { findDmPeerUserId, resolveStreamName, streamChipParts } from "@/lib/streams"
import { useWorkspaceStreams, useWorkspaceUsers, useWorkspaceDmPeers } from "@/stores/workspace-store"

type ChipIcon = ComponentType<{ className?: string }>

export type InAppLinkChipState =
  | { status: "resolved"; icon: ChipIcon; label: string; prefix?: string }
  | { status: "restricted"; icon: ChipIcon; label: string }
  | { status: "pending" }

export interface ChipMessageParts {
  lead: string
  tail: string
}

export function buildMessageChipParts(data: MessageLinkPreviewData): ChipMessageParts | null {
  const lead = data.authorName
  if (!lead) return null
  if (data.streamType === "dm") {
    return { lead, tail: data.recipientName ? ` to ${data.recipientName}` : "" }
  }
  if (data.streamName) {
    const name = data.streamType === "channel" ? `#${data.streamName.replace(/^#/, "")}` : data.streamName
    return { lead, tail: ` in ${name}` }
  }
  return { lead, tail: "" }
}

export function buildMessageChipLabel(data: MessageLinkPreviewData): string | null {
  const parts = buildMessageChipParts(data)
  return parts ? `${parts.lead}${parts.tail}` : null
}

export function buildLocalMessageParts(params: {
  authorId: string
  authorName: string
  streamId: string
  localName: string | null
  dmPeers: ReadonlyArray<{ streamId: string; userId: string }>
  currentUserId: string | null
  resolveName: (userId: string) => string
}): ChipMessageParts {
  const { authorId, authorName, streamId, localName, dmPeers, currentUserId, resolveName } = params
  const peerUserId = findDmPeerUserId(streamId, dmPeers)
  if (peerUserId !== undefined) {
    const recipientId = authorId === currentUserId ? peerUserId : currentUserId
    return { lead: authorName, tail: recipientId ? ` to ${resolveName(recipientId)}` : "" }
  }
  return { lead: authorName, tail: localName ? ` in ${localName}` : "" }
}

export function useInAppLinkChip({
  workspaceId,
  streamId,
  messageId,
  isMessage,
  url,
}: {
  workspaceId: string
  streamId: string
  messageId: string | null
  isMessage: boolean
  url: string
}): InAppLinkChipState {
  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const currentUserId = useCurrentWorkspaceUserId(workspaceId)
  const actors = useActors(workspaceId)
  const localName = useMemo(
    () => resolveStreamName(streamId, { streams, users, dmPeers }),
    [streamId, streams, users, dmPeers]
  )
  const cachedType = useMemo(() => streams.find((s) => s.id === streamId)?.type, [streams, streamId])

  const cachedMessageEvent = useLiveQuery(
    async () => {
      if (!isMessage || !streamId || !messageId) return null
      const event = await db.events
        .where("[workspaceId+streamId+eventType]")
        .equals([workspaceId, streamId, "message_created"])
        .filter((e) => (e.payload as { messageId?: string } | null)?.messageId === messageId)
        .first()
      return event ?? null
    },
    [workspaceId, isMessage, streamId, messageId],
    undefined
  )

  const needsResolve = isMessage ? cachedMessageEvent === null : !localName
  const { data, loading } = useResolvedInAppLink(workspaceId, undefined, needsResolve ? url : undefined, true)

  return useMemo<InAppLinkChipState>(() => {
    if (data?.accessTier === "cross_workspace") {
      return { status: "restricted", icon: Globe, label: "Another workspace" }
    }
    if (data?.accessTier === "private") {
      return { status: "restricted", icon: Lock, label: "Private conversation" }
    }
    if (data?.kind === "message" && data.deleted) {
      return { status: "restricted", icon: MessageSquare, label: "Deleted message" }
    }

    if (isMessage) {
      if ((cachedMessageEvent?.payload as { deletedAt?: string } | null)?.deletedAt) {
        return { status: "restricted", icon: MessageSquare, label: "Deleted message" }
      }

      const authorId = cachedMessageEvent?.actorId
      if (authorId) {
        const authorType = cachedMessageEvent.actorType ?? "user"
        const peerUserId = findDmPeerUserId(streamId, dmPeers)
        const isDmStream = cachedType === "dm" || peerUserId !== undefined
        if (isDmStream && (currentUserId === null || peerUserId === undefined)) {
          return { status: "pending" }
        }
        const lead = actors.getActorName(authorId, authorType)
        const parts = buildLocalMessageParts({
          authorId,
          authorName: lead,
          streamId,
          localName,
          dmPeers,
          currentUserId,
          resolveName: (id) => actors.getActorName(id, "user"),
        })
        return { status: "resolved", icon: MessageSquare, label: `${parts.lead}${parts.tail}` }
      }

      if (data?.kind === "message" && data.accessTier === "full") {
        const parts = buildMessageChipParts(data)
        if (parts) {
          return { status: "resolved", icon: MessageSquare, label: `${parts.lead}${parts.tail}` }
        }
        return { status: "resolved", icon: MessageSquare, label: "Message" }
      }
      if (cachedMessageEvent === undefined || loading) return { status: "pending" }
      return { status: "resolved", icon: MessageSquare, label: "Message" }
    }

    if (localName) {
      return { status: "resolved", ...streamChipParts(cachedType, localName) }
    }
    if (loading) return { status: "pending" }
    if (data?.kind === "stream" && data.streamName) {
      return { status: "resolved", ...streamChipParts(data.streamType, data.streamName) }
    }
    return { status: "resolved", icon: ChannelIcon, label: "Conversation" }
  }, [localName, loading, data, cachedType, isMessage, cachedMessageEvent, actors, dmPeers, streamId, currentUserId])
}
