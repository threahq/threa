import {
  STREAM_TYPE_CAPABILITIES,
  STREAM_TYPES,
  type StreamType,
  StreamTypes,
  type SidebarSectionOrder,
  type SidebarTypeSection,
  defaultSectionOrder,
  streamCapabilities,
  streamTypeCapabilities,
} from "@threahq/types"
import type { SidebarConfig, SidebarSection } from "./sidebar-config"
import type { SectionKey, StreamItemData } from "./types"
import { getActivityTime, getStreamSortName, isUnreadStream, sortStreams, sortStreamsStatic } from "./utils"

const IMPORTANT_LIMIT = 10
const RECENT_LIMIT = 5

const EMPTY_SET: ReadonlySet<string> = new Set()

function union(...sets: ReadonlySet<string>[]): ReadonlySet<string> {
  const nonEmpty = sets.filter((set) => set.size > 0)
  if (nonEmpty.length === 0) return EMPTY_SET
  if (nonEmpty.length === 1) return nonEmpty[0]
  const out = new Set<string>()
  for (const set of nonEmpty) for (const id of set) out.add(id)
  return out
}

export interface ResolveSectionsInput {
  processedStreams: StreamItemData[]
  virtualDmStreams: StreamItemData[]
  getUnreadCount: (streamId: string) => number
  streamIdsByLabel: Map<string, Set<string>>
  unreadStreamIds: ReadonlySet<string>
  inboxArrivedAt: Record<string, string>
  joinedAtByStreamId: ReadonlyMap<string, string>
  streamTypeById: ReadonlyMap<string, StreamType>
  keptThreadIds?: ReadonlySet<string>
  heldThreadIds?: ReadonlySet<string>
}

export interface ResolvedSection {
  section: SidebarSection
  items: StreamItemData[]
}

export function findSourceLabelId(streamId: string, resolved: ResolvedSection[]): string | null {
  for (const { section, items } of resolved) {
    if (section.spec.kind !== "label") continue
    if (items.some((item) => item.id === streamId)) return section.spec.labelId
  }
  return null
}

export function resolveSections(config: SidebarConfig, input: ResolveSectionsInput): ResolvedSection[] {
  const resolved = markHeldThreads(resolveFlat(config, input), input)
  return nestThreads(resolved)
}

function resolveFlat(config: SidebarConfig, input: ResolveSectionsInput): ResolvedSection[] {
  const claimed = new Set<string>()
  const customClaimed = new Set<string>()
  const labeledClaimed = new Set<string>()
  const overflowBuckets = new Set<SectionKey>()
  for (const section of config.sections) {
    if (section.spec.kind === "custom") for (const id of section.spec.streamIds) customClaimed.add(id)
    if (section.spec.kind === "label") {
      const ids = input.streamIdsByLabel.get(section.spec.labelId)
      if (ids) for (const id of ids) labeledClaimed.add(id)
    }
    if (section.spec.kind === "smart" && section.spec.bucket !== "other") {
      overflowBuckets.add(section.spec.bucket)
    }
  }

  const resolved = config.sections.map((section) => {
    const items = resolveItems(section, input, claimed, customClaimed, labeledClaimed)
    if (section.spec.kind !== "unread") for (const item of items) claimed.add(item.id)
    return { section, items }
  })

  const remainder = resolved.find(({ section }) => section.spec.kind === "smart" && section.spec.bucket === "other")
  if (!remainder) return resolved

  const idle = idleThreadIds(input)
  const overflow = [...input.processedStreams, ...input.virtualDmStreams].filter(
    (stream) =>
      !claimed.has(stream.id) &&
      !input.unreadStreamIds.has(stream.id) &&
      !idle.has(stream.id) &&
      overflowBuckets.has(stream.section)
  )
  if (overflow.length === 0) return resolved

  const items = orderSection(remainder.section, [...remainder.items, ...overflow], input)
  return resolved.map((entry) => (entry === remainder ? { ...entry, items } : entry))
}

function resolveItems(
  section: SidebarSection,
  input: ResolveSectionsInput,
  claimed: ReadonlySet<string>,
  customClaimed: ReadonlySet<string>,
  labeledClaimed: ReadonlySet<string>
): StreamItemData[] {
  const { spec } = section
  const unread = input.unreadStreamIds
  if (spec.kind === "unread") return resolveUnreadSection(section, input)
  if (spec.kind === "custom") return resolveCustomSection(section, spec.streamIds, input, union(claimed, unread))
  if (spec.kind === "label") {
    return resolveLabelSection(section, spec.labelId, input, union(claimed, customClaimed, unread))
  }
  const exclude = union(claimed, customClaimed, labeledClaimed, unread, idleThreadIds(input))
  if (spec.kind === "smart") return resolveSmartBucket(section, spec.bucket, input, exclude)
  if (spec.kind === "type") return resolveTypeSection(section, spec.streamType, input, exclude)
  return []
}

function orderSection(section: SidebarSection, items: StreamItemData[], input: ResolveSectionsInput): StreamItemData[] {
  const ordered = sortByOrder(items, section.order ?? defaultSectionOrder(section.spec), input)
  return section.reverse ? ordered.reverse() : ordered
}

function sortByOrder(
  items: StreamItemData[],
  order: SidebarSectionOrder | null,
  { joinedAtByStreamId, inboxArrivedAt }: ResolveSectionsInput
): StreamItemData[] {
  const byId = (a: StreamItemData, b: StreamItemData) => a.id.localeCompare(b.id)
  switch (order) {
    case null:
      return sortStreamsStatic(items, joinedAtByStreamId)
    case "name":
      return [...items].sort((a, b) => getStreamSortName(a).localeCompare(getStreamSortName(b)) || byId(a, b))
    case "activity":
      return [...items].sort((a, b) => getActivityTime(b) - getActivityTime(a) || byId(a, b))
    case "joined": {
      const joinedTime = (stream: StreamItemData) =>
        new Date(joinedAtByStreamId.get(stream.id) ?? stream.createdAt).getTime()
      return [...items].sort((a, b) => joinedTime(b) - joinedTime(a) || byId(a, b))
    }
    case "arrival": {
      const arrival = (stream: StreamItemData) => {
        const at = inboxArrivedAt[stream.id]
        return at === undefined ? Number.POSITIVE_INFINITY : new Date(at).getTime()
      }
      return [...items].sort((a, b) => arrival(a) - arrival(b) || getActivityTime(b) - getActivityTime(a) || byId(a, b))
    }
  }
}

function resolveUnreadSection(section: SidebarSection, input: ResolveSectionsInput): StreamItemData[] {
  if (input.unreadStreamIds.size === 0) return []
  const items = input.processedStreams.filter((stream) => input.unreadStreamIds.has(stream.id))
  return orderSection(section, items, input)
}

function resolveCustomSection(
  section: SidebarSection,
  streamIds: readonly string[],
  input: ResolveSectionsInput,
  exclude: ReadonlySet<string>
): StreamItemData[] {
  if (streamIds.length === 0) return []
  const members = new Set(streamIds)
  const items = input.processedStreams.filter((stream) => members.has(stream.id) && !exclude.has(stream.id))
  return orderSection(section, items, input)
}

function resolveLabelSection(
  section: SidebarSection,
  labelId: string,
  input: ResolveSectionsInput,
  exclude: ReadonlySet<string>
): StreamItemData[] {
  const streamIds = input.streamIdsByLabel.get(labelId)
  if (!streamIds || streamIds.size === 0) return []
  const items = input.processedStreams.filter((stream) => streamIds.has(stream.id) && !exclude.has(stream.id))
  return orderSection(section, items, input)
}

function resolveSmartBucket(
  section: SidebarSection,
  bucket: SectionKey,
  input: ResolveSectionsInput,
  exclude: ReadonlySet<string>
): StreamItemData[] {
  const { processedStreams, virtualDmStreams, getUnreadCount } = input
  const pool = [...processedStreams, ...virtualDmStreams].filter((stream) => !exclude.has(stream.id))
  const items = pool.filter((stream) => stream.section === bucket)

  switch (bucket) {
    case "important": {
      sortStreams(items, "importance", getUnreadCount)
      return orderSection(section, items.slice(0, IMPORTANT_LIMIT), input)
    }

    case "recent": {
      sortStreams(items, "activity", getUnreadCount)
      const unreads = items.filter((stream) => getUnreadCount(stream.id) > 0)
      const reads = items.filter((stream) => getUnreadCount(stream.id) === 0)
      const selected =
        unreads.length >= RECENT_LIMIT ? unreads : [...unreads, ...reads.slice(0, RECENT_LIMIT - unreads.length)]
      return orderSection(section, selected, input)
    }

    case "other":
      return orderSection(section, items, input)
  }
}

function resolveTypeSection(
  section: SidebarSection,
  streamType: SidebarTypeSection,
  input: ResolveSectionsInput,
  exclude: ReadonlySet<string>
): StreamItemData[] {
  const { processedStreams, virtualDmStreams, streamTypeById } = input
  const order = (items: StreamItemData[]) => orderSection(section, items, input)
  const streams = processedStreams.filter((stream) => !exclude.has(stream.id))
  const threads = streams.filter(
    (stream) =>
      streamCapabilities(stream).sidebarSection === "root" && threadHomeType(stream, streamTypeById) === streamType
  )
  const roots = STREAM_TYPES.filter(
    (type) => STREAM_TYPE_CAPABILITIES[type].root?.sidebarSection === streamType
  ).flatMap((type) => order(streams.filter((stream) => stream.type === type)))
  const drafts = streamType === "dm" ? virtualDmStreams.filter((stream) => !exclude.has(stream.id)) : []
  return [...roots, ...order(threads), ...drafts]
}

function threadHomeType(
  thread: StreamItemData,
  streamTypeById: ReadonlyMap<string, StreamType>
): SidebarTypeSection | null {
  const rootType = thread.rootStreamId ? streamTypeById.get(thread.rootStreamId) : undefined
  const section = rootType ? (streamTypeCapabilities(rootType).root?.sidebarSection ?? null) : null
  return section === "root" ? null : section
}

function idleThreadIds(input: ResolveSectionsInput): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const stream of input.processedStreams) {
    if (isReadUnkeptThread(stream, input) && !input.heldThreadIds?.has(stream.id)) ids.add(stream.id)
  }
  return ids
}

function isReadUnkeptThread(stream: StreamItemData, input: ResolveSectionsInput): boolean {
  return (
    stream.type === StreamTypes.THREAD &&
    !input.keptThreadIds?.has(stream.id) &&
    !stream.unreadReaction &&
    !isUnreadStream(stream, input.getUnreadCount(stream.id))
  )
}

function markHeldThreads(resolved: ResolvedSection[], input: ResolveSectionsInput): ResolvedSection[] {
  const heldThreadIds = input.heldThreadIds
  if (!heldThreadIds?.size) return resolved
  return resolved.map((entry) => {
    const kind = entry.section.spec.kind
    if (kind !== "smart" && kind !== "type") return entry
    const items = entry.items.map((item) =>
      heldThreadIds.has(item.id) && isReadUnkeptThread(item, input) ? { ...item, held: true } : item
    )
    return { ...entry, items }
  })
}

function nestThreads(resolved: ResolvedSection[]): ResolvedSection[] {
  const rootSection = new Map<string, number>()
  resolved.forEach(({ section, items }, index) => {
    if (section.spec.kind === "unread") return
    for (const item of items) if (item.type !== StreamTypes.THREAD) rootSection.set(item.id, index)
  })

  const children = new Map<string, StreamItemData[]>()
  const moved = new Set<string>()
  resolved.forEach(({ section, items }, index) => {
    if (section.spec.kind === "unread") return
    const automatic = section.spec.kind === "smart" || section.spec.kind === "type"
    for (const item of items) {
      if (item.type !== StreamTypes.THREAD || !item.rootStreamId) continue
      const target = rootSection.get(item.rootStreamId)
      if (target === undefined || (target !== index && !automatic)) continue
      const kids = children.get(item.rootStreamId) ?? []
      kids.push(item)
      children.set(item.rootStreamId, kids)
      moved.add(item.id)
    }
  })
  if (moved.size === 0) return resolved

  return resolved.map((entry) => {
    if (entry.section.spec.kind === "unread") return entry
    const items: StreamItemData[] = []
    for (const item of entry.items) {
      if (moved.has(item.id)) continue
      items.push(item)
      const kids = children.get(item.id)
      if (kids) for (const kid of kids) items.push({ ...kid, treeParentId: item.id })
    }
    return { ...entry, items }
  })
}
