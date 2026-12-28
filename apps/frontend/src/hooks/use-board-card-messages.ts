import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { liveQuery, type Subscription } from "dexie"
import type { CachedBoardPost, CachedEvent } from "@/db"
import { createDbScopedRegistry } from "@/lib/db-scoped-registry"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"
import { createDraftPanelId } from "@/contexts/panel-context"
import { useConversationBackfillMessages } from "@/stores/conversation-messages-store"
import type { RenderableMessage } from "@/components/message/message-item"
import { StreamTypes, type AuthorType } from "@threahq/types"
import { BOARD_RAIL_EVENT_TYPES } from "@/lib/board/board-rail-event-types"
import type { BoardViewPost } from "./use-stable-board-view"

interface MessageCreatedPayloadShape {
  messageId?: string
  contentMarkdown?: string
  reactions?: Record<string, string[]>
  attachments?: RenderableMessage["attachments"]
  linkPreviews?: RenderableMessage["linkPreviews"]
  memoEmbeds?: RenderableMessage["memoEmbeds"]
  editedAt?: string | null
  deletedAt?: string | null
  conversationId?: string
  clientMessageId?: string
}

function eventToRenderable(event: CachedEvent): RenderableMessage | null {
  const p = (event.payload ?? {}) as MessageCreatedPayloadShape
  if (!p.messageId || p.deletedAt) return null
  return {
    id: p.messageId,
    streamId: event.streamId,
    sequence: event.sequence,
    authorId: event.actorId ?? "",
    authorType: (event.actorType ?? "user") as AuthorType,
    contentMarkdown: p.contentMarkdown ?? "",
    reactions: p.reactions ?? {},
    createdAt: event.createdAt,
    editedAt: p.editedAt ?? null,
    attachments: p.attachments,
    linkPreviews: p.linkPreviews,
    memoEmbeds: p.memoEmbeds,
  }
}

interface StreamRail {
  messages: Map<string, RenderableMessage>
  seen: Set<string>
  deletedMessages: Map<string, RenderableMessage>
  taggedByConversation: Map<string, RenderableMessage[]>
  supersededClientIds: Set<string>
  events: CachedEvent[]
  resolved: boolean
}

const LOADING_RAIL: StreamRail = {
  messages: new Map(),
  seen: new Set(),
  deletedMessages: new Map(),
  taggedByConversation: new Map(),
  supersededClientIds: new Set(),
  events: [],
  resolved: false,
}

function buildRail(events: CachedEvent[], overlay?: Map<string, CachedEvent>): StreamRail {
  const messages = new Map<string, RenderableMessage>()
  const seen = new Set<string>()
  const deletedMessages = new Map<string, RenderableMessage>()
  const taggedByConversation = new Map<string, RenderableMessage[]>()
  const supersededClientIds = new Set<string>()
  const eventRows: CachedEvent[] = []
  const source = overlay ? [...new Map([...overlay, ...events.map((e) => [e.id, e] as const)]).values()] : events
  for (const event of source) {
    if (event.eventType !== "message_created") {
      eventRows.push(event)
      continue
    }
    const payload = (event.payload ?? {}) as MessageCreatedPayloadShape
    if (payload.messageId) seen.add(payload.messageId)
    if (payload.clientMessageId && !event._status) supersededClientIds.add(payload.clientMessageId)
    const message = eventToRenderable(event)
    if (!message) {
      if (payload.messageId && payload.deletedAt) {
        deletedMessages.set(payload.messageId, {
          id: payload.messageId,
          streamId: event.streamId,
          sequence: event.sequence,
          authorId: event.actorId ?? "",
          authorType: (event.actorType ?? "user") as AuthorType,
          contentMarkdown: "",
          reactions: {},
          createdAt: event.createdAt,
          deletedAt: payload.deletedAt,
        })
      }
      continue
    }
    messages.set(message.id, message)
    if (payload.conversationId) {
      const list = taggedByConversation.get(payload.conversationId)
      if (list) list.push(message)
      else taggedByConversation.set(payload.conversationId, [message])
    }
  }
  for (const list of taggedByConversation.values()) {
    list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
  }
  return {
    messages,
    seen,
    deletedMessages,
    taggedByConversation,
    supersededClientIds,
    events: eventRows,
    resolved: true,
  }
}

interface StreamRailEntry {
  rail: StreamRail
  events: CachedEvent[]
  overlay: Map<string, CachedEvent> | undefined
  listeners: Set<() => void>
  subscription: Subscription
  refCount: number
  teardown: ReturnType<typeof setTimeout> | null
}

const RAIL_TEARDOWN_GRACE_MS = 5000

const railRegistry = createDbScopedRegistry<StreamRailEntry>()

export function publishOptimisticRailEvent(event: CachedEvent): void {
  const entry = railRegistry.peek(workspaceScopedKey(event.workspaceId, event.streamId))
  if (!entry) return
  const overlay = entry.overlay ?? new Map<string, CachedEvent>()
  overlay.set(event.id, event)
  entry.overlay = overlay
  if (!entry.rail.resolved) return
  entry.rail = buildRail(entry.events, overlay)
  for (const notify of entry.listeners) notify()
}

export function revokeOptimisticRailEvent(id: string): void {
  for (const [, entry] of railRegistry.activeEntries()) {
    const overlay = entry.overlay
    if (!overlay?.delete(id)) continue
    if (overlay.size === 0) entry.overlay = undefined
    if (!entry.rail.resolved) continue
    entry.rail = buildRail(entry.events, entry.overlay)
    for (const notify of entry.listeners) notify()
  }
}

function pruneOverlay(entry: StreamRailEntry, events: CachedEvent[]): Map<string, CachedEvent> | undefined {
  const overlay = entry.overlay
  if (!overlay) return undefined
  for (const event of events) {
    overlay.delete(event.id)
    const clientMessageId = (event.payload as MessageCreatedPayloadShape | undefined)?.clientMessageId
    if (clientMessageId) overlay.delete(clientMessageId)
  }
  if (overlay.size > 0) return overlay
  entry.overlay = undefined
  return undefined
}

function subscribeStreamRail(workspaceId: string, streamId: string, listener: () => void): () => void {
  const { database, entry, isNew } = railRegistry.acquire(workspaceScopedKey(workspaceId, streamId), () => ({
    rail: LOADING_RAIL,
    events: [],
    overlay: undefined,
    listeners: new Set<() => void>(),
    refCount: 0,
    subscription: { unsubscribe() {} } as Subscription,
    teardown: null,
  }))
  if (isNew) {
    entry.subscription = liveQuery(() =>
      database.events
        .where("[workspaceId+streamId+eventType]")
        .anyOf(BOARD_RAIL_EVENT_TYPES.map((eventType) => [workspaceId, streamId, eventType]))
        .toArray()
    ).subscribe((events) => {
      if (!railRegistry.holds(database, workspaceScopedKey(workspaceId, streamId), entry)) return
      entry.events = events
      entry.rail = buildRail(events, pruneOverlay(entry, events))
      for (const notify of entry.listeners) notify()
    })
  }
  if (entry.teardown) {
    clearTimeout(entry.teardown)
    entry.teardown = null
  }
  entry.listeners.add(listener)
  entry.refCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    entry.listeners.delete(listener)
    entry.refCount -= 1
    if (entry.refCount <= 0 && !entry.teardown) {
      entry.teardown = setTimeout(() => {
        if (entry.refCount > 0) return
        entry.subscription.unsubscribe()
        entry.overlay = undefined
        railRegistry.remove(database, workspaceScopedKey(workspaceId, streamId), entry)
      }, RAIL_TEARDOWN_GRACE_MS)
    }
  }
}

interface MergedRail extends StreamRail {
  allResolved: boolean
}

function mergeRails(rails: StreamRail[], gatingCount: number): MergedRail {
  if (rails.length === 1) return { ...rails[0], allResolved: rails[0].resolved }
  const messages = new Map<string, RenderableMessage>()
  const seen = new Set<string>()
  const deletedMessages = new Map<string, RenderableMessage>()
  const taggedByConversation = new Map<string, RenderableMessage[]>()
  const supersededClientIds = new Set<string>()
  const eventsById = new Map<string, CachedEvent>()
  let resolved = true
  let allResolved = true
  rails.forEach((rail, i) => {
    if (!rail.resolved) {
      allResolved = false
      if (i < gatingCount) resolved = false
    }
    for (const [id, message] of rail.messages) messages.set(id, message)
    for (const id of rail.seen) seen.add(id)
    for (const [id, message] of rail.deletedMessages) deletedMessages.set(id, message)
    for (const id of rail.supersededClientIds) supersededClientIds.add(id)
    for (const event of rail.events) eventsById.set(event.id, event)
    for (const [conversationId, list] of rail.taggedByConversation) {
      const existing = taggedByConversation.get(conversationId)
      if (existing) existing.push(...list)
      else taggedByConversation.set(conversationId, [...list])
    }
  })
  for (const list of taggedByConversation.values()) {
    list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
  }
  const events = [...eventsById.values()].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  )
  return {
    messages,
    seen,
    deletedMessages,
    taggedByConversation,
    supersededClientIds,
    events,
    resolved,
    allResolved,
  }
}

function useMergedStreamRail(workspaceId: string, gatingStreamIds: string[], extraStreamIds: string[]): MergedRail {
  const gatingCount = gatingStreamIds.length
  const gatingKey = gatingStreamIds.join(",")
  const extraKey = extraStreamIds.join(",")
  const streamIds = useMemo(() => [...gatingStreamIds, ...extraStreamIds], [gatingKey, extraKey])
  const key = gatingKey + "|" + extraKey
  const cacheRef = useRef<{ inputs: StreamRail[]; merged: MergedRail } | null>(null)

  const subscribe = useCallback(
    (onChange: () => void) => {
      const unsubscribes = streamIds.map((id) => subscribeStreamRail(workspaceId, id, onChange))
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe()
      }
    },
    [workspaceId, key]
  )

  const getSnapshot = useCallback(() => {
    const inputs = streamIds.map((id) => railRegistry.peek(workspaceScopedKey(workspaceId, id))?.rail ?? LOADING_RAIL)
    const cached = cacheRef.current
    if (cached && cached.inputs.length === inputs.length && cached.inputs.every((rail, i) => rail === inputs[i])) {
      return cached.merged
    }
    const merged = mergeRails(inputs, gatingCount)
    cacheRef.current = { inputs, merged }
    return merged
  }, [workspaceId, key])

  return useSyncExternalStore(subscribe, getSnapshot)
}

interface ThreadIndexEntry {
  byParent: Map<string, string>
  listeners: Set<() => void>
  subscription: Subscription
  refCount: number
}

const threadIndexRegistry = createDbScopedRegistry<ThreadIndexEntry>()
const EMPTY_THREAD_IDS: string[] = []

function subscribeChildThreadIndex(workspaceId: string, listener: () => void): () => void {
  const { database, entry, isNew } = threadIndexRegistry.acquire(workspaceId, () => ({
    byParent: new Map<string, string>(),
    listeners: new Set<() => void>(),
    refCount: 0,
    subscription: { unsubscribe() {} } as Subscription,
  }))
  if (isNew) {
    entry.subscription = liveQuery(() =>
      database.streams.where("[workspaceId+type]").equals([workspaceId, StreamTypes.THREAD]).toArray()
    ).subscribe((threads) => {
      if (!threadIndexRegistry.holds(database, workspaceId, entry)) return
      const byParent = new Map<string, string>()
      for (const thread of threads) {
        const anchor = thread.parentAnchorId ?? thread.parentMessageId
        if (anchor) byParent.set(anchor, thread.id)
      }
      entry.byParent = byParent
      for (const notify of entry.listeners) notify()
    })
  }
  entry.listeners.add(listener)
  entry.refCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    entry.listeners.delete(listener)
    entry.refCount -= 1
    if (entry.refCount <= 0) {
      entry.subscription.unsubscribe()
      threadIndexRegistry.remove(database, workspaceId, entry)
    }
  }
}

function useChildThreadStreamIds(workspaceId: string, parentMessageIds: string[]): string[] {
  const parentsKey = parentMessageIds.join(",")
  const cacheRef = useRef<{ byParent: Map<string, string> | null; parentsKey: string; result: string[] } | null>(null)

  const subscribe = useCallback(
    (onChange: () => void) => subscribeChildThreadIndex(workspaceId, onChange),
    [workspaceId]
  )

  const getSnapshot = useCallback(() => {
    const byParent = threadIndexRegistry.peek(workspaceId)?.byParent ?? null
    const cached = cacheRef.current
    if (cached && cached.byParent === byParent && cached.parentsKey === parentsKey) return cached.result
    const ids: string[] = []
    if (byParent)
      for (const parentId of parentMessageIds) {
        const threadId = byParent.get(parentId)
        if (threadId) ids.push(threadId)
      }
    const result = ids.length > 0 ? ids : EMPTY_THREAD_IDS
    cacheRef.current = { byParent, parentsKey, result }
    return result
  }, [workspaceId, parentsKey])

  return useSyncExternalStore(subscribe, getSnapshot)
}

function useBoardRails<T extends string>(
  workspaceId: string,
  streamIds: readonly string[],
  read: (railOf: (streamId: string) => StreamRail | undefined) => T
): T {
  const key = [...new Set(streamIds)].sort().join(",")
  const subscribe = useCallback(
    (onChange: () => void) => {
      const unsubscribes = (key ? key.split(",") : []).map((id) => subscribeStreamRail(workspaceId, id, onChange))
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe()
      }
    },
    [workspaceId, key]
  )
  return useSyncExternalStore(subscribe, () =>
    read((streamId) => railRegistry.peek(workspaceScopedKey(workspaceId, streamId))?.rail)
  )
}

export function useResolvedBoardRails(workspaceId: string, streamIds: readonly string[]): ReadonlySet<string> {
  const resolved = useBoardRails(workspaceId, streamIds, (railOf) =>
    streamIds.filter((id) => railOf(id)?.resolved).join(",")
  )
  return useMemo(() => new Set(resolved ? resolved.split(",") : []), [resolved])
}

interface CardMessage {
  messageId: string
  streamIds: readonly string[]
}

export function newestMessageOf({
  conversation,
  streamIds = [],
}: Pick<CachedBoardPost, "conversation" | "streamIds">): CardMessage {
  return {
    messageId: (conversation.messageIds ?? []).reduce((newest, id) => (id > newest ? id : newest), ""),
    streamIds: [conversation.streamId, ...streamIds],
  }
}

export function useBoardMessageAuthors(
  workspaceId: string,
  wanted: readonly CardMessage[]
): ReadonlyMap<string, string> {
  const authors = useBoardRails(
    workspaceId,
    wanted.flatMap(({ streamIds }) => streamIds),
    (railOf) =>
      wanted
        .flatMap(({ messageId, streamIds }) => {
          for (const streamId of streamIds) {
            const message = railOf(streamId)?.messages.get(messageId)
            if (message) return [`${messageId}=${message.authorId}`]
          }
          return []
        })
        .join(",")
  )
  return useMemo(
    () => new Map(authors ? authors.split(",").map((pair) => pair.split("=") as [string, string]) : []),
    [authors]
  )
}

export function __boardRailRegistrySize(): number {
  return railRegistry.size()
}

export function __clearBoardRailRegistry(): void {
  for (const entry of railRegistry.all()) {
    if (entry.teardown) clearTimeout(entry.teardown)
    entry.subscription.unsubscribe()
  }
  railRegistry.clear()
  for (const entry of threadIndexRegistry.all()) entry.subscription.unsubscribe()
  threadIndexRegistry.clear()
}

export interface BoardCardMessages {
  openingMessage: RenderableMessage | null
  replies: RenderableMessage[]
  totalReplies: number
  trailingUnseen: number
  pendingReplies: RenderableMessage[]
  source: "events" | "backfill" | "projection"
  knownMessageIds: ReadonlySet<string>
  railCoversMembership: boolean
  events: CachedEvent[]
  messagesById: Map<string, RenderableMessage>
  taggedByConversation: Map<string, RenderableMessage[]>
  deletedById: Map<string, RenderableMessage>
  settlingIds: ReadonlySet<string>
}

export interface BoardCardExtraRails {
  branchStreamIds?: string[]
  extraDraftPanelIds?: string[]
}

const NO_PENDING: RenderableMessage[] = []
const NO_SETTLING: ReadonlySet<string> = new Set<string>()

export function applySettling(message: RenderableMessage, settlingIds: ReadonlySet<string>): RenderableMessage {
  const shouldSettle = !message.deletedAt && settlingIds.has(message.id)
  if (Boolean(message.settling) === shouldSettle) return message
  return { ...message, settling: shouldSettle }
}

export function applySettlingAll(messages: RenderableMessage[], settlingIds: ReadonlySet<string>): RenderableMessage[] {
  let changed = false
  const next = messages.map((message) => {
    const marked = applySettling(message, settlingIds)
    if (marked !== message) changed = true
    return marked
  })
  return changed ? next : messages
}

type BoardCardView = Omit<
  BoardCardMessages,
  "messagesById" | "taggedByConversation" | "deletedById" | "settlingIds" | "knownMessageIds" | "railCoversMembership"
> & {
  nextRetained: RenderableMessage[]
}

export function useBoardCardMessages(
  post: BoardViewPost,
  hostStreamType?: string,
  extraRails?: BoardCardExtraRails
): BoardCardMessages {
  const streamId = post.conversation.streamId
  const messageIds = post.conversation.messageIds
  const openingId = post.openingMessage?.id ?? null
  const branchStreamIds = extraRails?.branchStreamIds ?? EMPTY_THREAD_IDS
  const branchStreamKey = branchStreamIds.join(",")
  const extraDraftPanelIds = extraRails?.extraDraftPanelIds ?? EMPTY_THREAD_IDS
  const extraDraftPanelKey = extraDraftPanelIds.join(",")

  const replyIds = useMemo(
    () => (openingId && openingId === messageIds[0] ? messageIds.slice(1) : messageIds),
    [openingId, messageIds]
  )

  const messageIdsKey = messageIds.join(",")
  const parentMessageIds = useMemo(
    () => [...new Set([...(openingId ? [openingId] : []), ...messageIds])],
    [openingId, messageIdsKey]
  )
  const childThreadIds = useChildThreadStreamIds(post.workspaceId, parentMessageIds)
  const childThreadKey = childThreadIds.join(",")
  const streamIdsKey = (post.streamIds ?? []).join(",")
  const openingStreamId = post.openingMessage?.streamId ?? null
  const recentStreamsKey = post.recentMessages.map((m) => m.streamId ?? "").join(",")
  const threadable = hostStreamType === StreamTypes.CHANNEL || hostStreamType === StreamTypes.DM
  const gatingStreamIds = useMemo(() => {
    const branchSet = new Set(branchStreamIds)
    const set = new Set<string>([streamId])
    for (const id of post.streamIds ?? []) if (!branchSet.has(id)) set.add(id)
    if (openingStreamId) set.add(openingStreamId)
    for (const message of post.recentMessages) if (message.streamId) set.add(message.streamId)
    return [...set].sort()
  }, [streamId, streamIdsKey, openingStreamId, recentStreamsKey, branchStreamKey])
  const gatingKey = gatingStreamIds.join(",")
  const extraStreamIds = useMemo(() => {
    const gating = new Set(gatingStreamIds)
    const set = new Set<string>()
    for (const id of childThreadIds) if (!gating.has(id)) set.add(id)
    for (const id of branchStreamIds) if (!gating.has(id)) set.add(id)
    for (const id of extraDraftPanelIds) if (!gating.has(id)) set.add(id)
    if (threadable && messageIds.length <= 1 && openingId) {
      const panel = createDraftPanelId(streamId, openingId)
      if (!gating.has(panel)) set.add(panel)
    }
    return [...set].sort()
  }, [childThreadKey, gatingKey, threadable, messageIdsKey, openingId, streamId, branchStreamKey, extraDraftPanelKey])

  const rail = useMergedStreamRail(post.workspaceId, gatingStreamIds, extraStreamIds)
  const conversationId = post.conversation.id

  const railKnowsEveryMember =
    (openingId === null || rail.seen.has(openingId)) && replyIds.every((id) => rail.seen.has(id))
  const backfillRows = useConversationBackfillMessages(post.workspaceId, conversationId, {
    enabled: rail.resolved && !railKnowsEveryMember,
  })
  const backfillById = useMemo(() => {
    if (backfillRows.length === 0) return null
    const map = new Map<string, RenderableMessage>()
    for (const row of backfillRows) {
      map.set(row.messageId, {
        id: row.id,
        streamId: row.streamId,
        authorId: row.authorId,
        authorType: row.authorType,
        contentMarkdown: row.contentMarkdown,
        reactions: row.reactions,
        attachments: row.attachments,
        linkPreviews: row.linkPreviews,
        memoEmbeds: row.memoEmbeds,
        createdAt: row.createdAt,
        editedAt: row.editedAt,
        deletedAt: row.deletedAt ?? null,
      })
    }
    return map
  }, [backfillRows])
  const settlingKey = (post.settlingMessageIds ?? []).join(",")
  const settlingIds = useMemo<ReadonlySet<string>>(
    () => (settlingKey ? new Set(settlingKey.split(",")) : NO_SETTLING),
    [settlingKey]
  )
  const retainedPendingRef = useRef<RenderableMessage[]>(NO_PENDING)
  const lastLiveRef = useRef<{ conversationId: string; view: BoardCardView } | null>(null)
  const pendingEpisodeRef = useRef<{ conversationId: string; baseline: Set<string> } | null>(null)
  const firstListedRef = useRef<{ conversationId: string; ids: Set<string> } | null>(null)

  const view = useMemo(() => {
    const retained = retainedPendingRef.current

    const lastLive = lastLiveRef.current
    if (!rail.allResolved && lastLive?.conversationId === conversationId) return lastLive.view

    const replyIdSet = new Set(replyIds)
    const tagged = rail.taggedByConversation.get(conversationId)
    const unconfirmed = tagged
      ? tagged.filter((m) => !replyIdSet.has(m.id) && !rail.supersededClientIds.has(m.id))
      : NO_PENDING
    const pendingReplies = unconfirmed.length > 0 ? unconfirmed : NO_PENDING

    const serverTotal = openingId !== null && openingId === messageIds[0] ? messageIds.length - 1 : post.totalReplies

    const openingSeen = openingId !== null && rail.seen.has(openingId)
    const conversationSeen = rail.resolved && (openingSeen || replyIds.some((id) => rail.seen.has(id)))
    const backfillSeen =
      backfillById !== null &&
      ((openingId !== null && backfillById.has(openingId)) || replyIds.some((id) => backfillById.has(id)))

    let openingMessage = (post.openingMessage as RenderableMessage | null) ?? null
    if (openingId !== null && backfillById?.has(openingId)) openingMessage = backfillById.get(openingId) ?? null
    if (openingId !== null && rail.seen.has(openingId))
      openingMessage = rail.messages.get(openingId) ?? rail.deletedMessages.get(openingId) ?? null

    if (!conversationSeen && !backfillSeen) {
      const nextRetained = pendingReplies.length > 0 ? pendingReplies : retained
      return {
        openingMessage,
        replies: post.recentMessages as RenderableMessage[],
        totalReplies: serverTotal,
        trailingUnseen: 0,
        pendingReplies,
        source: "projection" as const,
        events: rail.events,
        nextRetained,
      }
    }

    const liveReplies: RenderableMessage[] = []
    const recentById = new Map(post.recentMessages.map((m) => [m.id, m as RenderableMessage]))
    for (const id of replyIds) {
      const message = rail.seen.has(id)
        ? (rail.messages.get(id) ?? rail.deletedMessages.get(id))
        : (backfillById?.get(id) ?? recentById.get(id))
      if (message) liveReplies.push(message)
    }
    liveReplies.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

    const liveUndeletedCount = liveReplies.reduce((n, m) => (m.deletedAt ? n : n + 1), 0)
    const bridgeCount = pendingReplies === NO_PENDING ? Math.max(0, retained.length - liveUndeletedCount) : 0
    const replies =
      bridgeCount > 0
        ? [...liveReplies, ...retained.slice(retained.length - bridgeCount)].sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          )
        : liveReplies

    const fullySynced = replyIds.every((id) => rail.seen.has(id) || backfillById?.has(id) === true)
    const episode = pendingEpisodeRef.current
    const baseline = episode && episode.conversationId === conversationId ? episode.baseline : null
    let episodeArrivals = 0
    if (baseline) for (const id of replyIds) if (!rail.seen.has(id) && !baseline.has(id)) episodeArrivals++
    const covered = Math.min(pendingReplies.length, episodeArrivals)
    const undeletedReplyCount = replies.reduce((n, m) => (m.deletedAt ? n : n + 1), 0)
    const totalReplies = fullySynced ? liveUndeletedCount : Math.max(serverTotal - covered, undeletedReplyCount)
    let newestKnownId = openingId ?? ""
    for (const m of liveReplies) if (m.id > newestKnownId) newestKnownId = m.id
    const firstListed = firstListedRef.current?.conversationId === conversationId ? firstListedRef.current.ids : null
    let unseenNewer = 0
    if (firstListed)
      for (const id of replyIds)
        if (id > newestKnownId && !firstListed.has(id) && !rail.seen.has(id) && backfillById?.has(id) !== true)
          unseenNewer++
    const trailingUnseen = Math.max(0, unseenNewer - covered)

    let nextRetained: RenderableMessage[]
    if (pendingReplies.length > 0) nextRetained = pendingReplies
    else if (bridgeCount > 0) nextRetained = retained
    else nextRetained = NO_PENDING

    return {
      openingMessage,
      replies,
      totalReplies,
      trailingUnseen,
      pendingReplies,
      source: conversationSeen ? ("events" as const) : ("backfill" as const),
      events: rail.events,
      nextRetained,
    }
  }, [rail, replyIds, openingId, messageIds, post, conversationId, backfillById])

  useEffect(() => {
    retainedPendingRef.current = view.nextRetained
    if (view.source !== "projection") lastLiveRef.current = { conversationId, view }
    if (firstListedRef.current?.conversationId !== conversationId) {
      firstListedRef.current = { conversationId, ids: new Set(replyIds) }
    }
    if (view.pendingReplies.length > 0) {
      const episode = pendingEpisodeRef.current
      if (!episode || episode.conversationId !== conversationId) {
        pendingEpisodeRef.current = { conversationId, baseline: new Set(replyIds) }
      }
    } else {
      pendingEpisodeRef.current = null
    }
  }, [view, conversationId, replyIds])

  const knownMessageIds = useMemo<ReadonlySet<string>>(() => {
    if (!backfillById) return rail.seen
    const set = new Set(rail.seen)
    for (const id of backfillById.keys()) set.add(id)
    return set
  }, [rail.seen, backfillById])

  return useMemo(
    () => ({
      ...view,
      openingMessage: view.openingMessage ? applySettling(view.openingMessage, settlingIds) : null,
      replies: applySettlingAll(view.replies, settlingIds),
      pendingReplies: applySettlingAll(view.pendingReplies, settlingIds),
      messagesById: rail.messages,
      taggedByConversation: rail.taggedByConversation,
      deletedById: rail.deletedMessages,
      settlingIds,
      knownMessageIds,
      railCoversMembership: rail.resolved && railKnowsEveryMember,
    }),
    [
      view,
      settlingIds,
      rail.messages,
      rail.taggedByConversation,
      rail.deletedMessages,
      rail.resolved,
      railKnowsEveryMember,
      knownMessageIds,
    ]
  )
}
