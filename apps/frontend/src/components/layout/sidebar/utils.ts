import { serializeToMarkdown } from "@threahq/prosemirror"
import {
  AuthorTypes,
  StreamTypes,
  Visibilities,
  type AuthorType,
  type JSONContent,
  type StreamWithPreview,
  isOpenVisibility,
  streamCapabilities,
  type Visibility,
} from "@threahq/types"
import { createDmDraftId } from "@/hooks/use-stream-or-draft"
import { stripMarkdownToInline, truncateInline } from "@/lib/markdown"
import { getStreamName } from "@/lib/streams"
import { isPickableUser } from "@/stores/workspace-store"
import type { SectionKey, SortType, StreamItemData, UrgencyLevel } from "./types"

interface VirtualDmUser {
  id: string
  name: string
  originWorkspaceId?: string | null
}

export function buildVirtualDmDrafts(args: {
  workspaceId: string
  currentUserId: string | null
  workspaceUsers: readonly VirtualDmUser[]
  dmPeerUserIds: readonly string[]
  isDmOpen: (peerUserId: string) => boolean
}): StreamItemData[] {
  const { workspaceId, currentUserId, workspaceUsers, dmPeerUserIds, isDmOpen } = args
  if (workspaceUsers.length === 0 || !currentUserId) return []

  const dmPeerIds = new Set(dmPeerUserIds)
  const now = new Date().toISOString()

  return workspaceUsers
    .filter(isPickableUser)
    .filter((workspaceUser) => workspaceUser.id !== currentUserId)
    .filter((workspaceUser) => !dmPeerIds.has(workspaceUser.id))
    .filter((workspaceUser) => isDmOpen(workspaceUser.id))
    .map(
      (workspaceUser): StreamItemData => ({
        id: createDmDraftId(workspaceUser.id),
        workspaceId,
        type: StreamTypes.DM,
        displayName: workspaceUser.name,
        slug: null,
        description: null,
        visibility: Visibilities.PRIVATE,
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "off",
        companionPersonaId: null,
        createdBy: currentUserId,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        lastMessagePreview: null,
        urgency: "quiet",
        section: "other",
        dmPeerUserId: workspaceUser.id,
        treeRootId: null,
      })
    )
    .sort((a, b) => (a.displayName ?? "").localeCompare(b.displayName ?? ""))
}

interface SidebarVisibilityStream {
  id: string
  archivedAt: string | null
  rootStreamId: string | null
  visibility: Visibility
}

export function isSidebarStreamVisible(
  stream: SidebarVisibilityStream,
  memberStreamIds: ReadonlySet<string>,
  sealedStreamIds: ReadonlySet<string>,
  hiddenStreamIds: ReadonlySet<string>
): boolean {
  if (hiddenStreamIds.has(stream.id)) return false
  if (stream.archivedAt || sealedStreamIds.has(stream.id)) return false
  if (!isOpenVisibility(stream.visibility)) return true
  return memberStreamIds.has(stream.id)
}

interface TreeStream {
  type: string
  parentStreamId: string | null
  rootStreamId: string | null
}

export function sidebarTreeRootId(
  stream: TreeStream,
  streamsById: ReadonlyMap<string, Pick<TreeStream, "rootStreamId">>
): string | null {
  if (streamCapabilities(stream).sidebarSection !== "root") return null
  if (stream.rootStreamId || !stream.parentStreamId) return stream.rootStreamId
  return streamsById.get(stream.parentStreamId)?.rootStreamId ?? stream.parentStreamId
}

interface StreamWithOptionalPreview {
  lastMessagePreview?: { authorType: AuthorType } | null
}

export function calculateUrgency(
  stream: StreamWithOptionalPreview,
  unreadCount: number,
  mentionCount: number,
  isMuted: boolean,
  activityCount = 0
): UrgencyLevel {
  if (isMuted) return "quiet"

  if (mentionCount > 0) return "mentions"

  if (unreadCount > 0 || activityCount > 0) {
    const authorType = stream.lastMessagePreview?.authorType
    if (authorType === AuthorTypes.PERSONA) return "ai"
    if (authorType === AuthorTypes.BOT) return "bot"
    return "activity"
  }

  return "quiet"
}

export function isUnreadStream(stream: { urgency: UrgencyLevel }, unreadCount: number): boolean {
  return unreadCount > 0 && stream.urgency !== "quiet"
}

export function categorizeStream(
  stream: StreamWithPreview,
  unreadCount: number,
  urgency: UrgencyLevel,
  activityCount = 0
): SectionKey {
  if (urgency === "mentions" || (urgency === "ai" && unreadCount > 0)) {
    return "important"
  }

  if (urgency !== "quiet" && (unreadCount > 0 || activityCount > 0)) {
    return "recent"
  }

  if (stream.lastMessagePreview) {
    const diff = Date.now() - new Date(stream.lastMessagePreview.createdAt).getTime()
    const sevenDays = 7 * 24 * 60 * 60 * 1000
    if (diff < sevenDays) {
      return "recent"
    }
  }

  return "other"
}

export function truncateContent(
  content: JSONContent | string,
  maxLength: number = 50,
  toEmoji?: (shortcode: string) => string | null
): string {
  const markdown = typeof content === "string" ? content : serializeToMarkdown(content)
  const stripped = stripMarkdownToInline(markdown, toEmoji)
  return truncateInline(stripped, maxLength, "...")
}

export function getStreamSortName(stream: StreamWithPreview): string {
  return (getStreamName(stream) ?? "").toLowerCase()
}

export function getActivityTime(stream: {
  lastMessagePreview?: { createdAt: string } | null
  createdAt: string
}): number {
  const timestamp = stream.lastMessagePreview?.createdAt ?? stream.createdAt
  return new Date(timestamp).getTime()
}

export function sortStreams(
  streams: StreamItemData[],
  sortType: SortType,
  getUnreadCount: (streamId: string) => number
): StreamItemData[] {
  switch (sortType) {
    case "activity":
      return streams.sort((a, b) => getActivityTime(b) - getActivityTime(a))

    case "importance":
      return streams.sort((a, b) => {
        if (a.urgency === "mentions" && b.urgency !== "mentions") return -1
        if (a.urgency !== "mentions" && b.urgency === "mentions") return 1
        if (a.urgency === "ai" && b.urgency !== "ai") return -1
        if (a.urgency !== "ai" && b.urgency === "ai") return 1
        return getUnreadCount(b.id) - getUnreadCount(a.id)
      })
  }
}

export function sortStreamsStatic(
  streams: StreamItemData[],
  joinedAtByStreamId: ReadonlyMap<string, string>
): StreamItemData[] {
  const channels = streams.filter((stream) => stream.type === StreamTypes.CHANNEL)
  const others = streams.filter((stream) => stream.type !== StreamTypes.CHANNEL)

  others.sort((a, b) => {
    const joinedA = joinedAtByStreamId.get(a.id) ?? a.createdAt
    const joinedB = joinedAtByStreamId.get(b.id) ?? b.createdAt
    const diff = new Date(joinedB).getTime() - new Date(joinedA).getTime()
    return diff !== 0 ? diff : a.id.localeCompare(b.id)
  })
  channels.sort((a, b) => getStreamSortName(a).localeCompare(getStreamSortName(b)))

  return [...others, ...channels]
}
