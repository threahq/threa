import {
  ActivityTypes,
  isMentionActivityType,
  type Activity,
  type AuthorType,
  type WorkspaceBootstrap,
} from "@threahq/types"

export interface UnreadCounterState {
  unreadCounts: Record<string, number>
  unreadActivities: Activity[]
  activityCounts: Record<string, number>
  mentionCounts: Record<string, number>
  unreadActivityCount: number
  latestOrdinals?: Record<string, number>
  readMessageIds?: Record<string, string[]>
  inboxHeldStreamIds?: string[]
  inboxArrivedAt?: Record<string, string>
}

function overlaySize(state: UnreadCounterState, streamId: string): number {
  return state.readMessageIds?.[streamId]?.length ?? 0
}

function setOverlay(state: UnreadCounterState, streamId: string, ids: string[]): UnreadCounterState {
  const current = state.readMessageIds?.[streamId]
  if (ids.length === 0) {
    if (current === undefined) return state
    const next = { ...state.readMessageIds }
    delete next[streamId]
    return { ...state, readMessageIds: next }
  }
  if (current === ids) return state
  return { ...state, readMessageIds: { ...state.readMessageIds, [streamId]: ids } }
}

export function deriveActivityCounts(rows: Activity[]): {
  activityCounts: Record<string, number>
  mentionCounts: Record<string, number>
  unreadActivityCount: number
} {
  const activityCounts: Record<string, number> = {}
  const mentionCounts: Record<string, number> = {}
  for (const row of rows) {
    if (!row.streamId) continue
    activityCounts[row.streamId] = (activityCounts[row.streamId] ?? 0) + 1
    if (isMentionActivityType(row.activityType)) {
      mentionCounts[row.streamId] = (mentionCounts[row.streamId] ?? 0) + 1
    }
  }
  return { activityCounts, mentionCounts, unreadActivityCount: rows.length }
}

export interface UnreadReactionSignal {
  emojis: string[]
  actorId: string
  actorType: AuthorType
  count: number
}

export function deriveUnreadReactions(rows: readonly Activity[]): Record<string, UnreadReactionSignal> {
  const byStream: Record<string, Activity[]> = {}
  for (const row of rows) {
    if (row.activityType !== ActivityTypes.REACTION || !row.streamId || !row.emoji || row.isSelf) continue
    ;(byStream[row.streamId] ??= []).push(row)
  }
  const signals: Record<string, UnreadReactionSignal> = {}
  for (const [streamId, reactions] of Object.entries(byStream)) {
    reactions.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const [latest] = reactions
    signals[streamId] = {
      emojis: [...new Set(reactions.map((reaction) => reaction.emoji as string))],
      actorId: latest.actorId,
      actorType: latest.actorType as AuthorType,
      count: reactions.length,
    }
  }
  return signals
}

function withActivities(state: UnreadCounterState, rows: Activity[]): UnreadCounterState {
  return { ...state, unreadActivities: rows, ...deriveActivityCounts(rows) }
}

export function upsertActivity(state: UnreadCounterState, activity: Activity): UnreadCounterState {
  if (activity.isSelf) return state
  const rows = state.unreadActivities.filter((a) => a.id !== activity.id)
  rows.push(activity)
  return withActivities(state, rows)
}

export function dropActivitiesForStream(state: UnreadCounterState, streamId: string): UnreadCounterState {
  if (!state.unreadActivities.some((a) => a.streamId === streamId)) return state
  return withActivities(
    state,
    state.unreadActivities.filter((a) => a.streamId !== streamId)
  )
}

export function dropActivitiesById(state: UnreadCounterState, activityIds: readonly string[]): UnreadCounterState {
  if (activityIds.length === 0) return state
  const ids = new Set(activityIds)
  if (!state.unreadActivities.some((a) => ids.has(a.id))) return state
  return withActivities(
    state,
    state.unreadActivities.filter((a) => !ids.has(a.id))
  )
}

interface ReactionActivityMatch {
  messageId: string
  actorId: string
  emoji: string
}

export function isReactionActivity(activity: Activity, match: ReactionActivityMatch): boolean {
  return (
    activity.activityType === "reaction" &&
    activity.messageId === match.messageId &&
    activity.actorId === match.actorId &&
    activity.emoji === match.emoji
  )
}

export function dropReactionActivity(state: UnreadCounterState, match: ReactionActivityMatch): UnreadCounterState {
  const rows = state.unreadActivities.filter((a) => !isReactionActivity(a, match))
  if (rows.length === state.unreadActivities.length) return state
  return withActivities(state, rows)
}

export function rehomeActivities(
  state: UnreadCounterState,
  fromStreamId: string,
  toStreamId: string,
  messageIds: readonly string[]
): UnreadCounterState {
  const moved = new Set(messageIds)
  const shouldRehome = (a: Activity): boolean =>
    a.streamId === fromStreamId && a.messageId !== null && moved.has(a.messageId)
  if (!state.unreadActivities.some(shouldRehome)) return state
  return withActivities(
    state,
    state.unreadActivities.map((a) => (shouldRehome(a) ? { ...a, streamId: toStreamId } : a))
  )
}

function dropArrivalIfSettled(state: UnreadCounterState, streamId: string): UnreadCounterState {
  if (state.inboxArrivedAt?.[streamId] === undefined) return state
  const unread = state.unreadCounts[streamId] ?? 0
  const held = state.inboxHeldStreamIds?.includes(streamId) ?? false
  if (unread > 0 || held) return state
  const next = { ...state.inboxArrivedAt }
  delete next[streamId]
  return { ...state, inboxArrivedAt: next }
}

export function applyInboxHeld(
  state: UnreadCounterState,
  streamIds: readonly string[],
  held: boolean
): UnreadCounterState {
  if (streamIds.length === 0) return state
  const next = new Set(state.inboxHeldStreamIds ?? [])
  let changed = false
  for (const streamId of streamIds) {
    if (held ? !next.has(streamId) : next.has(streamId)) {
      held ? next.add(streamId) : next.delete(streamId)
      changed = true
    }
  }
  if (!changed) return state
  let result: UnreadCounterState = { ...state, inboxHeldStreamIds: Array.from(next) }
  if (!held) {
    for (const streamId of streamIds) result = dropArrivalIfSettled(result, streamId)
  }
  return result
}

export function applyStreamActivityOrdinal(
  state: UnreadCounterState,
  streamId: string,
  messageOrdinal: number,
  opts: { isOwnMessage: boolean; createdAt?: string }
): UnreadCounterState {
  const ov = overlaySize(state, streamId)
  const prevLatest = state.latestOrdinals?.[streamId]
  let latest: number
  let read: number
  if (prevLatest === undefined) {
    latest = messageOrdinal
    read = opts.isOwnMessage ? latest : Math.max(0, latest - (state.unreadCounts[streamId] ?? 0) - 1 - ov)
  } else {
    const prevRead = Math.max(0, prevLatest - (state.unreadCounts[streamId] ?? 0) - ov)
    latest = Math.max(prevLatest, messageOrdinal)
    read = opts.isOwnMessage ? Math.max(prevRead, messageOrdinal) : prevRead
  }
  const wasInInbox = (state.unreadCounts[streamId] ?? 0) > 0 || (state.inboxHeldStreamIds?.includes(streamId) ?? false)
  const inboxArrivedAt =
    !opts.isOwnMessage &&
    opts.createdAt !== undefined &&
    (!wasInInbox || state.inboxArrivedAt?.[streamId] === undefined)
      ? { ...state.inboxArrivedAt, [streamId]: opts.createdAt }
      : state.inboxArrivedAt
  return {
    ...state,
    latestOrdinals: { ...state.latestOrdinals, [streamId]: latest },
    unreadCounts: { ...state.unreadCounts, [streamId]: Math.max(0, latest - read - ov) },
    inboxArrivedAt,
  }
}

export function applyStreamReadOrdinal(
  state: UnreadCounterState,
  streamId: string,
  lastReadOrdinal: number,
  readMessageIds?: string[],
  inboxHeld?: boolean
): UnreadCounterState {
  const prevOv = overlaySize(state, streamId)
  const prevLatest = state.latestOrdinals?.[streamId]
  const latest = Math.max(prevLatest ?? 0, lastReadOrdinal)
  const prevRead =
    prevLatest === undefined ? lastReadOrdinal : Math.max(0, prevLatest - (state.unreadCounts[streamId] ?? 0) - prevOv)
  const read = Math.max(prevRead, lastReadOrdinal)
  const withOverlay = readMessageIds !== undefined ? setOverlay(state, streamId, readMessageIds) : state
  const ov = overlaySize(withOverlay, streamId)
  const next = lastReadOrdinal >= prevRead ? dropActivitiesForStream(withOverlay, streamId) : withOverlay
  const held = inboxHeld === undefined ? next : applyInboxHeld(next, [streamId], inboxHeld)
  const unread = Math.max(0, latest - read - ov)
  const result = {
    ...held,
    latestOrdinals: { ...held.latestOrdinals, [streamId]: latest },
    unreadCounts: { ...held.unreadCounts, [streamId]: unread },
  }
  return dropArrivalIfSettled(result, streamId)
}

export function applyStreamReadSet(
  state: UnreadCounterState,
  streamId: string,
  lastReadOrdinal: number,
  readMessageIds?: string[]
): UnreadCounterState {
  const withOverlay = readMessageIds !== undefined ? setOverlay(state, streamId, readMessageIds) : state
  const ov = overlaySize(withOverlay, streamId)
  const latest = Math.max(withOverlay.latestOrdinals?.[streamId] ?? 0, lastReadOrdinal)
  return {
    ...withOverlay,
    latestOrdinals: { ...withOverlay.latestOrdinals, [streamId]: latest },
    unreadCounts: { ...withOverlay.unreadCounts, [streamId]: Math.max(0, latest - lastReadOrdinal - ov) },
  }
}

export function applyStreamsReadAllOrdinals(
  state: UnreadCounterState,
  reads: Array<{ streamId: string; lastReadOrdinal: number }>
): UnreadCounterState {
  let next = state
  for (const read of reads) {
    next = applyStreamReadOrdinal(next, read.streamId, read.lastReadOrdinal, [])
  }
  return next
}

export function applyStreamReadMessages(
  state: UnreadCounterState,
  streamId: string,
  snapshot: { readMessageIds: string[]; lastReadOrdinal: number }
): UnreadCounterState {
  const prevOv = overlaySize(state, streamId)
  const prevLatest = state.latestOrdinals?.[streamId]
  const latest = Math.max(prevLatest ?? 0, snapshot.lastReadOrdinal)
  const prevRead =
    prevLatest === undefined
      ? snapshot.lastReadOrdinal
      : Math.max(0, prevLatest - (state.unreadCounts[streamId] ?? 0) - prevOv)
  const read = Math.max(prevRead, snapshot.lastReadOrdinal)
  const withOverlay = setOverlay(state, streamId, snapshot.readMessageIds)
  const ov = snapshot.readMessageIds.length
  return {
    ...withOverlay,
    latestOrdinals: { ...withOverlay.latestOrdinals, [streamId]: latest },
    unreadCounts: { ...withOverlay.unreadCounts, [streamId]: Math.max(0, latest - read - ov) },
  }
}

export function applyMovedSourceOrdinal(
  state: UnreadCounterState,
  streamId: string,
  sourceMessageOrdinal: number,
  movedMessageIds: readonly string[] = []
): UnreadCounterState {
  const ovBefore = overlaySize(state, streamId)
  const prevUnread = state.unreadCounts[streamId] ?? 0
  const base = state.latestOrdinals?.[streamId] ?? sourceMessageOrdinal
  const read = Math.max(0, base - prevUnread - ovBefore)

  const moved = new Set(movedMessageIds)
  const remaining = (state.readMessageIds?.[streamId] ?? []).filter((id) => !moved.has(id))
  const next = setOverlay(state, streamId, remaining)
  const ovAfter = overlaySize(next, streamId)

  return {
    ...next,
    latestOrdinals: { ...next.latestOrdinals, [streamId]: sourceMessageOrdinal },
    unreadCounts: { ...next.unreadCounts, [streamId]: Math.max(0, sourceMessageOrdinal - read - ovAfter) },
  }
}

export function dropMessageActivities(state: UnreadCounterState, messageId: string): UnreadCounterState {
  const rows = state.unreadActivities.filter((a) => a.messageId !== messageId)
  if (rows.length === state.unreadActivities.length) return state
  return withActivities(state, rows)
}

export function reconcileActivities(state: UnreadCounterState, serverRows: Activity[]): UnreadCounterState {
  return withActivities(
    state,
    serverRows.filter((a) => !a.isSelf)
  )
}

export function bootstrapActivityCacheFields(bootstrap: WorkspaceBootstrap): {
  unreadActivities: Activity[]
  activityCounts: Record<string, number>
  mentionCounts: Record<string, number>
  unreadActivityCount: number
} {
  const rows = bootstrap.unreadActivities ?? []
  return { unreadActivities: rows, ...deriveActivityCounts(rows) }
}

export function diffCounterStreams(prev: UnreadCounterState, next: UnreadCounterState): Set<string> {
  const out = new Set<string>()
  if (prev === next) return out
  for (const record of [
    [prev.unreadCounts, next.unreadCounts],
    [prev.latestOrdinals ?? {}, next.latestOrdinals ?? {}],
  ] as const) {
    const [a, b] = record
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if ((a[id] ?? 0) !== (b[id] ?? 0)) out.add(id)
    }
  }
  const overlayIds = new Set([...Object.keys(prev.readMessageIds ?? {}), ...Object.keys(next.readMessageIds ?? {})])
  for (const id of overlayIds) {
    const a = prev.readMessageIds?.[id] ?? []
    const b = next.readMessageIds?.[id] ?? []
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) out.add(id)
  }
  const sig = (rows: Activity[]): Map<string, string> => {
    const byStream = new Map<string, string[]>()
    for (const row of rows) {
      if (row.streamId === null) continue
      const ids = byStream.get(row.streamId) ?? []
      ids.push(row.id)
      byStream.set(row.streamId, ids)
    }
    return new Map([...byStream].map(([id, ids]) => [id, ids.sort().join(" ")]))
  }
  const prevSig = sig(prev.unreadActivities)
  const nextSig = sig(next.unreadActivities)
  for (const id of new Set([...prevSig.keys(), ...nextSig.keys()])) {
    if (prevSig.get(id) !== nextSig.get(id)) out.add(id)
  }
  const prevHeld = new Set(prev.inboxHeldStreamIds ?? [])
  const nextHeld = new Set(next.inboxHeldStreamIds ?? [])
  for (const id of new Set([...prevHeld, ...nextHeld])) {
    if (prevHeld.has(id) !== nextHeld.has(id)) out.add(id)
  }
  const arrivalIds = new Set([...Object.keys(prev.inboxArrivedAt ?? {}), ...Object.keys(next.inboxArrivedAt ?? {})])
  for (const id of arrivalIds) {
    if ((prev.inboxArrivedAt?.[id] ?? null) !== (next.inboxArrivedAt?.[id] ?? null)) out.add(id)
  }
  return out
}

export function pruneCounterTouches(
  touches: Record<string, number> | undefined,
  since: number | undefined
): Record<string, number> {
  if (!touches || since === undefined) return {}
  const out: Record<string, number> = {}
  for (const [streamId, touchedAt] of Object.entries(touches)) {
    if (touchedAt >= since) out[streamId] = touchedAt
  }
  return out
}

export interface LocalCounterCache {
  unreadCounts: Record<string, number>
  unreadActivities?: Activity[]
  latestOrdinals?: Record<string, number>
  readMessageIds?: Record<string, string[]>
  inboxHeldStreamIds?: string[]
  inboxArrivedAt?: Record<string, string>
  mutedStreamIds: string[]
  counterTouchedAt?: Record<string, number>
  mutedTouchedAt?: Record<string, number>
}

export function mergeBootstrapUnreadFields(
  bootstrap: WorkspaceBootstrap,
  local: LocalCounterCache | undefined,
  fetchStartedAt: number | undefined
): {
  unreadCounts: Record<string, number>
  unreadActivities: Activity[]
  activityCounts: Record<string, number>
  mentionCounts: Record<string, number>
  unreadActivityCount: number
  latestOrdinals: Record<string, number>
  readMessageIds: Record<string, string[]>
  inboxHeldStreamIds: string[]
  inboxArrivedAt: Record<string, string>
  mutedStreamIds: string[]
  counterTouchedAt: Record<string, number>
  mutedTouchedAt: Record<string, number>
} {
  const counterTouchedAt = pruneCounterTouches(local?.counterTouchedAt, fetchStartedAt)
  const mutedTouchedAt = pruneCounterTouches(local?.mutedTouchedAt, fetchStartedAt)
  const touched = new Set(Object.keys(counterTouchedAt))
  const muteTouched = new Set(Object.keys(mutedTouchedAt))
  if (!local || (touched.size === 0 && muteTouched.size === 0)) {
    return {
      unreadCounts: bootstrap.unreadCounts,
      ...bootstrapActivityCacheFields(bootstrap),
      latestOrdinals: bootstrap.messageCounts ?? {},
      readMessageIds: bootstrap.readMessageIds ?? {},
      inboxHeldStreamIds: bootstrap.inboxHeldStreamIds ?? [],
      inboxArrivedAt: bootstrap.inboxArrivedAt ?? {},
      mutedStreamIds: bootstrap.mutedStreamIds,
      counterTouchedAt,
      mutedTouchedAt,
    }
  }
  const unreadCounts = { ...bootstrap.unreadCounts }
  const latestOrdinals = { ...bootstrap.messageCounts }
  const readMessageIds = { ...bootstrap.readMessageIds }
  const inboxHeldStreamIds = new Set(bootstrap.inboxHeldStreamIds ?? [])
  const inboxArrivedAt = { ...bootstrap.inboxArrivedAt }
  for (const streamId of touched) {
    unreadCounts[streamId] = local.unreadCounts[streamId] ?? 0
    const localOrdinal = local.latestOrdinals?.[streamId]
    if (localOrdinal !== undefined) latestOrdinals[streamId] = localOrdinal
    else delete latestOrdinals[streamId]
    const localOverlay = local.readMessageIds?.[streamId]
    if (localOverlay !== undefined) readMessageIds[streamId] = localOverlay
    else delete readMessageIds[streamId]
    if (local.inboxHeldStreamIds?.includes(streamId)) inboxHeldStreamIds.add(streamId)
    else inboxHeldStreamIds.delete(streamId)
    const localArrival = local.inboxArrivedAt?.[streamId]
    if (localArrival !== undefined) inboxArrivedAt[streamId] = localArrival
    else delete inboxArrivedAt[streamId]
  }
  const mutedStreamIds = new Set(bootstrap.mutedStreamIds)
  for (const streamId of muteTouched) {
    if (local.mutedStreamIds.includes(streamId)) mutedStreamIds.add(streamId)
    else mutedStreamIds.delete(streamId)
  }
  const rows = [
    ...(bootstrap.unreadActivities ?? []).filter((a) => !a.isSelf && !(a.streamId !== null && touched.has(a.streamId))),
    ...(local.unreadActivities ?? []).filter((a) => a.streamId !== null && touched.has(a.streamId)),
  ]
  return {
    unreadCounts,
    unreadActivities: rows,
    ...deriveActivityCounts(rows),
    latestOrdinals,
    readMessageIds,
    inboxHeldStreamIds: Array.from(inboxHeldStreamIds),
    inboxArrivedAt,
    mutedStreamIds: Array.from(mutedStreamIds),
    counterTouchedAt,
    mutedTouchedAt,
  }
}

export function toCounterState(bootstrap: WorkspaceBootstrap): UnreadCounterState {
  const rows = bootstrap.unreadActivities ?? []
  return {
    unreadCounts: bootstrap.unreadCounts,
    unreadActivities: rows,
    ...deriveActivityCounts(rows),
    latestOrdinals: bootstrap.messageCounts,
    readMessageIds: bootstrap.readMessageIds,
    inboxHeldStreamIds: bootstrap.inboxHeldStreamIds,
    inboxArrivedAt: bootstrap.inboxArrivedAt,
  }
}

export function withCounterState(bootstrap: WorkspaceBootstrap, state: UnreadCounterState): WorkspaceBootstrap {
  return {
    ...bootstrap,
    unreadCounts: state.unreadCounts,
    unreadActivities: state.unreadActivities,
    mentionCounts: state.mentionCounts,
    activityCounts: state.activityCounts,
    unreadActivityCount: state.unreadActivityCount,
    messageCounts: state.latestOrdinals,
    readMessageIds: state.readMessageIds,
    inboxHeldStreamIds: state.inboxHeldStreamIds,
    inboxArrivedAt: state.inboxArrivedAt,
  }
}
