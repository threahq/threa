import {
  NOTIFICATION_INHERIT_DEPTH,
  NotificationLevels,
  resolveInheritedNotificationLevel,
  type InheritedNotificationLevel,
  type NotificationLevel,
  type Stream,
} from "@threahq/types"

type StreamLink = Pick<Stream, "id" | "type" | "parentStreamId" | "archivedAt">

export interface MuteSources {
  streams: ReadonlyMap<string, StreamLink>
  levels: ReadonlyMap<string, NotificationLevel | null>
}

export function muteSources(
  streams: Iterable<StreamLink>,
  memberships: Iterable<{ streamId: string; notificationLevel: NotificationLevel | null }>
): MuteSources {
  return {
    streams: new Map(Array.from(streams, (stream) => [stream.id, stream])),
    levels: new Map(Array.from(memberships, (membership) => [membership.streamId, membership.notificationLevel])),
  }
}

interface CachedAncestor {
  streamId: string
  level: NotificationLevel | null | undefined
}

interface CachedWalk {
  ancestors: CachedAncestor[]
  unknownParentId: string | null
}

function walkCachedAncestors(stream: Pick<StreamLink, "parentStreamId">, sources: MuteSources): CachedWalk {
  const ancestors: CachedAncestor[] = []
  let parentId = stream.parentStreamId
  while (parentId && ancestors.length < NOTIFICATION_INHERIT_DEPTH) {
    const parent = sources.streams.get(parentId)
    if (!parent || parent.archivedAt) return { ancestors, unknownParentId: parentId }
    const level = sources.levels.get(parentId)
    ancestors.push({ streamId: parentId, level })
    if (level) break
    parentId = parent.parentStreamId
  }
  return { ancestors, unknownParentId: null }
}

export function inheritedNotificationLevel(
  stream: Pick<StreamLink, "type" | "parentStreamId"> & { id?: string },
  sources: MuteSources,
  serverMutedStreamIds: ReadonlySet<string> | undefined
): InheritedNotificationLevel<{ streamId: string }> {
  const walk = walkCachedAncestors(stream, sources)
  if (!walk.unknownParentId) return resolveInheritedNotificationLevel(stream.type, walk.ancestors)
  const serverSaysMuted =
    stream.id !== undefined && sources.levels.get(stream.id) == null && serverMutedStreamIds?.has(stream.id)
  if (serverSaysMuted) return { level: NotificationLevels.MUTED, from: { streamId: walk.unknownParentId } }
  return resolveInheritedNotificationLevel(stream.type, [])
}

export function refreshMutedStreams(
  muted: Set<string>,
  changedStreamIds: Iterable<string>,
  sources: MuteSources
): string[] {
  const changed = new Set(changedStreamIds)
  const refreshed: string[] = []
  for (const streamId of new Set([...changed, ...sources.levels.keys()])) {
    const stream = sources.streams.get(streamId)
    if (!stream) continue
    const walk = walkCachedAncestors(stream, sources)
    if (!changed.has(streamId) && !walk.ancestors.some((ancestor) => changed.has(ancestor.streamId))) continue
    const ownLevel = sources.levels.get(streamId)
    if (!ownLevel && walk.unknownParentId) continue
    const level = ownLevel ?? resolveInheritedNotificationLevel(stream.type, walk.ancestors).level
    if (level === NotificationLevels.MUTED) muted.add(streamId)
    else muted.delete(streamId)
    refreshed.push(streamId)
  }
  return refreshed
}
