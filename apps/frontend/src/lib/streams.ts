import { SLUG_MAX_LENGTH, StreamTypes, isOpenVisibility, streamCapabilities } from "@threahq/types"
import type { StreamType, Visibility } from "@threahq/types"
import { Bell, File, FileText, Hash, MessageSquare, MessageSquareDashed, NotebookPen } from "lucide-react"
import type { ComponentType } from "react"

export const STREAM_ICONS: Record<StreamType, ComponentType<{ className?: string }>> = {
  [StreamTypes.SCRATCHPAD]: FileText,
  [StreamTypes.CHANNEL]: Hash,
  [StreamTypes.DM]: MessageSquare,
  [StreamTypes.THREAD]: MessageSquare,
  [StreamTypes.SYSTEM]: Bell,
  [StreamTypes.ASIDE]: MessageSquareDashed,
  [StreamTypes.DOC]: File,
}

type ArchiveOwner = { createdBy: string } | null | undefined

export function canChangeArchiveState(userId: string | null | undefined, stream: ArchiveOwner, root: ArchiveOwner) {
  return !!userId && (stream?.createdBy === userId || root?.createdBy === userId)
}

export function offersArchiveToggle(
  userId: string | null | undefined,
  stream: { createdBy: string; archivedAt: string | null } | null | undefined,
  root: ArchiveOwner,
  ancestorArchived: boolean
) {
  return canChangeArchiveState(userId, stream, root) && (!ancestorArchived || stream?.archivedAt != null)
}

export function isUtilityStream(stream: { purpose?: string | null }): boolean {
  return stream.purpose != null
}

export function isHiddenStreamType(stream: { type: string; parentStreamId: string | null }): boolean {
  return !streamCapabilities(stream).listed
}

export function hiddenStreamIds(
  streams: readonly { id: string; type: string; parentStreamId: string | null; rootStreamId?: string | null }[]
): Set<string> {
  const hidden = new Set<string>()
  for (const stream of streams) if (isHiddenStreamType(stream)) hidden.add(stream.id)
  for (const stream of streams) if (stream.rootStreamId && hidden.has(stream.rootStreamId)) hidden.add(stream.id)
  return hidden
}

export function getStreamTypeLabel(type: StreamType): string {
  switch (type) {
    case StreamTypes.SCRATCHPAD:
      return "Scratchpad"
    case StreamTypes.CHANNEL:
      return "Channel"
    case StreamTypes.DM:
      return "DM"
    case StreamTypes.THREAD:
      return "Thread"
    case StreamTypes.ASIDE:
      return "Aside"
    case StreamTypes.DOC:
      return "Doc"
    default:
      return type
  }
}

export function getStreamName(stream: {
  type: string
  slug?: string | null
  displayName?: string | null
}): string | null {
  const name = streamBareName(stream)
  return stream.type === StreamTypes.CHANNEL && name ? `#${name}` : name
}

export function streamBareName(stream: {
  type: string
  slug?: string | null
  displayName?: string | null
}): string | null {
  if (stream.type === StreamTypes.CHANNEL) return stream.slug || null
  return stream.displayName ?? null
}

export function findDmPeerUserId(
  streamId: string,
  dmPeers: ReadonlyArray<{ streamId: string; userId: string }>
): string | undefined {
  return dmPeers.find((peer) => peer.streamId === streamId)?.userId
}

export function resolveDmDisplayName(
  streamId: string,
  workspaceUsers: Array<{ id: string; name: string }>,
  dmPeers: ReadonlyArray<{ streamId: string; userId: string }>
): string | null {
  const peerUserId = findDmPeerUserId(streamId, dmPeers)
  if (!peerUserId) return null
  return workspaceUsers.find((u) => u.id === peerUserId)?.name ?? null
}

export type FallbackContext = "sidebar" | "activity" | "breadcrumb" | "generic" | "noun"

const FALLBACK_LABELS: Record<string, Record<FallbackContext, string>> = {
  scratchpad: {
    sidebar: "New scratchpad",
    activity: "a scratchpad",
    breadcrumb: "Untitled",
    generic: "Untitled",
    noun: "scratchpad",
  },
  thread: { sidebar: "New thread", activity: "a thread", breadcrumb: "Thread", generic: "Thread", noun: "thread" },
  channel: { sidebar: "Untitled", activity: "a channel", breadcrumb: "...", generic: "Untitled", noun: "channel" },
  dm: { sidebar: "Direct message", activity: "a conversation", breadcrumb: "DM", generic: "DM", noun: "DM" },
  system: { sidebar: "System", activity: "system", breadcrumb: "System", generic: "System", noun: "system stream" },
  aside: { sidebar: "New aside", activity: "an aside", breadcrumb: "Aside", generic: "Aside", noun: "aside" },
  doc: { sidebar: "Untitled", activity: "a doc", breadcrumb: "Untitled", generic: "Untitled", noun: "doc" },
}

export function streamFallbackLabel(type: StreamType, context: FallbackContext): string {
  return FALLBACK_LABELS[type]?.[context] ?? "Untitled"
}

export function streamLabel(
  stream: { type: string; slug?: string | null; displayName?: string | null },
  context: FallbackContext = "generic"
): string {
  return getStreamName(stream) ?? streamFallbackLabel(stream.type as StreamType, context)
}

export interface StreamNameCaches {
  streams: Array<{ id: string; type: StreamType; slug?: string | null; displayName?: string | null }>
  users: Array<{ id: string; name: string }>
  dmPeers: Array<{ streamId: string; userId: string }>
}

export function resolveStreamName(
  streamId: string,
  caches: StreamNameCaches,
  context: FallbackContext = "generic"
): string | null {
  const peerName = resolveDmDisplayName(streamId, caches.users, caches.dmPeers)
  if (peerName) return peerName
  const stream = caches.streams.find((s) => s.id === streamId)
  if (stream) return streamLabel(stream, context)
  return null
}

export const LINKABLE_STREAM_TYPES: readonly StreamType[] = [StreamTypes.CHANNEL, StreamTypes.SCRATCHPAD]

export interface StreamChipParts {
  icon: ComponentType<{ className?: string }>
  label: string
  prefix?: string
}

export function streamChipParts(type: StreamType | undefined, name: string): StreamChipParts {
  if (type === StreamTypes.CHANNEL) return { icon: Hash, label: name.replace(/^#/, ""), prefix: "#" }
  return { icon: type === StreamTypes.SCRATCHPAD ? NotebookPen : MessageSquare, label: name }
}

export function isLinkableStreamType(type: string): boolean {
  return LINKABLE_STREAM_TYPES.includes(type as StreamType)
}

export function streamChipSlug(stream: { type: string; slug?: string | null; displayName?: string | null }): string {
  if (stream.slug) return stream.slug
  const folded = streamLabel(stream, "generic")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, "")
  return folded || streamFallbackLabel(stream.type as StreamType, "noun")
}

export const MAX_STREAM_CHAIN_DEPTH = 32

export interface ArchivalChainStream {
  id: string
  archivedAt?: string | null
  parentStreamId?: string | null
  rootStreamId?: string | null
}

export type ArchivedAncestor<T> = { resolved: true; sealedBy: T | null } | { resolved: false; sealedBy: null }

export function findArchivedAncestor<T extends ArchivalChainStream>(
  stream: ArchivalChainStream,
  lookup: (id: string) => T | undefined
): ArchivedAncestor<T> {
  let parentId = stream.parentStreamId ?? null
  for (let depth = 0; parentId && depth < MAX_STREAM_CHAIN_DEPTH; depth++) {
    const parent = lookup(parentId)
    if (!parent) break
    if (parent.archivedAt) return { resolved: true, sealedBy: parent }
    parentId = parent.parentStreamId ?? null
  }
  if (!parentId) return { resolved: true, sealedBy: null }
  const root = stream.rootStreamId ? lookup(stream.rootStreamId) : undefined
  if (root?.archivedAt) return { resolved: true, sealedBy: root }
  return { resolved: false, sealedBy: null }
}

export function collectSealedStreamIds(streams: readonly ArchivalChainStream[]): Set<string> {
  const byId = new Map(streams.map((stream) => [stream.id, stream]))
  const sealed = new Set<string>()
  for (const stream of streams) {
    if (stream.archivedAt || findArchivedAncestor(stream, (id) => byId.get(id)).sealedBy) sealed.add(stream.id)
  }
  return sealed
}

export function canReadThroughRoot(
  stream: { id: string; rootStreamId?: string | null },
  streamsById: ReadonlyMap<string, { visibility: Visibility }>,
  memberStreamIds: ReadonlySet<string>
): boolean {
  const rootId = stream.rootStreamId ?? stream.id
  if (memberStreamIds.has(rootId)) return true
  const root = streamsById.get(rootId)
  return root !== undefined && isOpenVisibility(root.visibility)
}
