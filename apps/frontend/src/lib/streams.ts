import { SLUG_MAX_LENGTH, StreamTypes, isOpenVisibility, streamCapabilities } from "@threahq/types"
import type { StreamType, Visibility } from "@threahq/types"
import { Bell, File, FileText, Hash, MessageSquare, MessageSquareDashed, NotebookPen } from "lucide-react"
import type { ComponentType } from "react"

/**
 * Canonical icon for each stream type. Shared by the quick-switcher list
 * and the share-message picker so the visual vocabulary doesn't drift
 * between two surfaces that ultimately list the same streams.
 */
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

/** Mirrors the backend's `assertCanArchive`: a stream's creator or its root's creator may archive or unarchive it. */
export function canChangeArchiveState(userId: string | null | undefined, stream: ArchiveOwner, root: ArchiveOwner) {
  return !!userId && (stream?.createdBy === userId || root?.createdBy === userId)
}

/** Under an archived ancestor the stream is already read-only, so only unarchiving the stream itself is offered. */
export function offersArchiveToggle(
  userId: string | null | undefined,
  stream: { createdBy: string; archivedAt: string | null } | null | undefined,
  root: ArchiveOwner,
  ancestorArchived: boolean
) {
  return canChangeArchiveState(userId, stream, root) && (!ancestorArchived || stream?.archivedAt != null)
}

/**
 * A system-purpose stream (e.g. the persona editor's test scratchpad) is fully
 * functional when mounted directly but must not appear in user-facing stream
 * LISTS (sidebar, quick switcher). Multiple code paths legitimately persist
 * such a stream to IDB (any detail fetch does), so listing surfaces filter at
 * read time with this predicate rather than every writer guarding — and name
 * resolution (`useStreamName`) stays unfiltered so labels still resolve.
 */
export function isUtilityStream(stream: { purpose?: string | null }): boolean {
  return stream.purpose != null
}

/**
 * A stream that never lists by itself: an aside is reachable only through its
 * anchor row in the host stream (and the command palette, own asides only), and
 * a hosted doc through its host's docs.
 * The sidebar, the unread badge, the last-location landing and the stream
 * pickers all apply this one predicate instead of each knowing the type — an
 * unhandled aside would otherwise inherit scratchpad listing and light the
 * badge on every agent reply, against its decided silent attention.
 */
export function isHiddenStreamType(stream: { type: string; parentStreamId: string | null }): boolean {
  return !streamCapabilities(stream).listed
}

/**
 * The ids that never list, out of a workspace's cached streams: every hidden
 * stream and every stream rooted in one (a thread opened inside an aside is a
 * `thread` row whose root is the aside). For the surfaces that aggregate over
 * all streams — the tab badge, the last-location landing, label lists — where
 * a row's own type is not enough to tell.
 */
export function hiddenStreamIds(
  streams: readonly { id: string; type: string; parentStreamId: string | null; rootStreamId?: string | null }[]
): Set<string> {
  const hidden = new Set<string>()
  for (const stream of streams) if (isHiddenStreamType(stream)) hidden.add(stream.id)
  for (const stream of streams) if (stream.rootStreamId && hidden.has(stream.rootStreamId)) hidden.add(stream.id)
  return hidden
}

/** Human-readable label for a stream type ("Scratchpad", "Channel", …). */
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

/**
 * Returns the resolved display name for a stream, or null if the stream
 * has no name yet (draft scratchpad, new thread, etc.).
 *
 * Channels use their slug prefixed with #.
 * DMs should arrive from bootstrap with displayName pre-resolved to participant names.
 * Threads/scratchpads use their AI-generated displayName or null for drafts.
 */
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

/**
 * Resolves the display name for a DM stream from local workspace caches.
 *
 * DM display names are viewer-specific and only computed on the backend at
 * bootstrap time. Socket events (`stream:created`, `stream:updated`) carry the
 * raw DB row with `displayName: null`, which can overwrite IDB state before a
 * bootstrap refetch lands. Resolving from the peer user via `dmPeers` +
 * `workspaceUsers` keeps the UI correct regardless of what the cached
 * `stream.displayName` happens to contain.
 *
 * Returns null when the peer user cannot be resolved yet (caller should fall
 * back to whatever name it already has).
 */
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

/** Context-appropriate fallback text for streams that truly have no name yet. */
export function streamFallbackLabel(type: StreamType, context: FallbackContext): string {
  return FALLBACK_LABELS[type]?.[context] ?? "Untitled"
}

/**
 * The display label for a stream object — always a non-null string. Resolves
 * the name (channel slug / displayName) and falls through to a context-
 * appropriate placeholder when the stream has no name yet.
 *
 * This is the entry point for any surface that renders a stream's name and
 * needs a guaranteed string. Use the nullable `getStreamName` only when you
 * genuinely need null (sort/search keys, or a bespoke caller-specific
 * fallback). For DM objects whose `displayName` may be stale, resolve the peer
 * first (or go through `resolveStreamName`/`useStreamName` by id).
 */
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

/**
 * Resolve a stream's display name from the workspace caches by id — the single
 * entry point any surface should use when it has a stream id and wants a label.
 *
 * DMs resolve from the peer user first, which works even when the DM's stream
 * object isn't in the streams cache (`dmPeers` covers every DM the viewer
 * belongs to). Other types use the cached stream's name with a context
 * fallback. Returns null only when the id matches no DM peer and no cached
 * stream, so the caller can layer its own last-resort fallback (e.g. a
 * persisted snapshot name).
 *
 * Prefer the `useStreamName` hook in components; this pure function exists for
 * non-hook contexts (list mappers, tests) and as the hook's implementation.
 */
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

/**
 * The stream types a `#` link can point at: the workspace's named, linkable
 * rooms. One list, because the composer's suggestion source and the renderer's
 * id→url/label map have to agree — a type offered by one and not resolved by
 * the other inserts a chip that renders as dead plain text.
 */
export const LINKABLE_STREAM_TYPES: readonly StreamType[] = [StreamTypes.CHANNEL, StreamTypes.SCRATCHPAD]

export interface StreamChipParts {
  icon: ComponentType<{ className?: string }>
  /** The bare name, never carrying the sigil — no surface doubles the `#`. */
  label: string
  /** The channel sigil, rendered as text ahead of the label. Channels only. */
  prefix?: string
}

/**
 * How a stream reads inside an inline chip — the `#` mention and the in-app
 * stream link render the identical shape, in the composer and the timeline
 * alike. A channel carries its sigil as `prefix` so it reads as a mention;
 * every other type leads with `icon`.
 *
 * The scratchpad glyph is deliberately not {@link STREAM_ICONS}': a chip sits in
 * a line of prose, where the note glyph reads as a written page, while the
 * sidebar and pickers keep the flatter document mark across a whole list.
 */
export function streamChipParts(type: StreamType | undefined, name: string): StreamChipParts {
  if (type === StreamTypes.CHANNEL) return { icon: Hash, label: name.replace(/^#/, ""), prefix: "#" }
  return { icon: type === StreamTypes.SCRATCHPAD ? NotebookPen : MessageSquare, label: name }
}

/** Whether a `#` chip may point at this stream type ({@link LINKABLE_STREAM_TYPES}). */
export function isLinkableStreamType(type: string): boolean {
  return LINKABLE_STREAM_TYPES.includes(type as StreamType)
}

/**
 * Label for a `#` chip pointing at `stream`. Channels carry a slug; scratchpads
 * never do (`createScratchpad` mints none), so their display name is folded into
 * slug shape. The chip's `attrs.id` is the authoritative reference (INV-64) and
 * this is display only, so a fold collision between two same-named pads is
 * harmless.
 */
export function streamChipSlug(stream: { type: string; slug?: string | null; displayName?: string | null }): string {
  if (stream.slug) return stream.slug
  const folded = streamLabel(stream, "generic")
    .toLowerCase()
    // Letters and digits in any script (INV-54): folding to ASCII would empty
    // out a name written in one, and the chip would read `#scratchpad`.
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, "")
  return folded || streamFallbackLabel(stream.type as StreamType, "noun")
}

/** Same bound as the backend's `effectivelyArchivedSql` recursive CTE. */
export const MAX_STREAM_CHAIN_DEPTH = 32

export interface ArchivalChainStream {
  id: string
  archivedAt?: string | null
  parentStreamId?: string | null
  rootStreamId?: string | null
}

/**
 * `resolved: false` means a link of the parent chain is missing from the cache,
 * so no verdict can be given locally and the caller's cold-load fallback
 * applies. `resolved: true, sealedBy: null` is a real "nothing archived above"
 * and must beat a stale fallback (the unarchive-flicker bug).
 */
export type ArchivedAncestor<T> = { resolved: true; sealedBy: T | null } | { resolved: false; sealedBy: null }

/**
 * The nearest archived stream above `stream` along `parentStreamId`, mirroring
 * the backend's inheritance rule: a thread under an archived thread (at any
 * depth), or an aside under an archived host, is sealed. When the chain has a
 * hole, the root row still answers if it is archived (everything under it is
 * sealed); otherwise the walk is unresolved.
 */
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

/**
 * Ids of every cached stream that is archived itself or has an archived
 * ancestor resolvable from the same rows. An unresolvable chain counts as not
 * sealed so listings never hide a stream on missing data.
 */
export function collectSealedStreamIds(streams: readonly ArchivalChainStream[]): Set<string> {
  const byId = new Map(streams.map((stream) => [stream.id, stream]))
  const sealed = new Set<string>()
  for (const stream of streams) {
    if (stream.archivedAt || findArchivedAncestor(stream, (id) => byId.get(id)).sealedBy) sealed.add(stream.id)
  }
  return sealed
}

/**
 * Whether the viewer can read a stream (INV-62): access comes from its root,
 * never the stream itself, so a thread is readable when the viewer is a member
 * of its root or the root is public. A root missing from `streamsById` grants nothing.
 */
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
