import { useCallback, useSyncExternalStore } from "react"
import { liveQuery, type Subscription } from "dexie"
import { StreamTypes } from "@threahq/types"
import { type CachedBoardPost, type CachedStream } from "@/db"
import { createDbScopedRegistry } from "@/lib/db-scoped-registry"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { streamLabel } from "@/lib/streams"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import type { RenderableMessage } from "@/components/message/message-item"
import type { BranchConversationView } from "@/lib/board/branch-grouping"
import { applySettlingAll } from "@/hooks/use-board-card-messages"

export interface ConversationGraph {
  conversationByAnchorStreamId: Map<string, CachedBoardPost>
  conversationIdByMemberMessageId: Map<string, string>
  conversationById: Map<string, CachedBoardPost>
  storedParentConversationId: Map<string, string>
  storedChildConversationIds: Map<string, string[]>
}

const EMPTY_GRAPH: ConversationGraph = {
  conversationByAnchorStreamId: new Map(),
  conversationIdByMemberMessageId: new Map(),
  conversationById: new Map(),
  storedParentConversationId: new Map(),
  storedChildConversationIds: new Map(),
}

export function buildConversationGraph(posts: CachedBoardPost[]): ConversationGraph {
  return buildGraph(posts)
}

function buildGraph(posts: CachedBoardPost[]): ConversationGraph {
  const conversationByAnchorStreamId = new Map<string, CachedBoardPost>()
  const conversationIdByMemberMessageId = new Map<string, string>()
  const conversationById = new Map<string, CachedBoardPost>()
  const storedParentConversationId = new Map<string, string>()
  const storedChildConversationIds = new Map<string, string[]>()
  for (const post of posts) {
    conversationById.set(post.id, post)
    const storedParent = post.conversation.parentConversationId
    if (storedParent && storedParent !== post.id) {
      storedParentConversationId.set(post.id, storedParent)
      const siblings = storedChildConversationIds.get(storedParent)
      if (siblings) siblings.push(post.id)
      else storedChildConversationIds.set(storedParent, [post.id])
    }
    const anchor = post.conversation.streamId
    if (post.rootStreamId !== undefined && post.rootStreamId !== anchor) {
      conversationByAnchorStreamId.set(anchor, post)
    }
    for (const messageId of post.conversation.messageIds ?? []) conversationIdByMemberMessageId.set(messageId, post.id)
  }
  return {
    conversationByAnchorStreamId,
    conversationIdByMemberMessageId,
    conversationById,
    storedParentConversationId,
    storedChildConversationIds,
  }
}

interface GraphEntry {
  graph: ConversationGraph
  resolved: boolean
  listeners: Set<() => void>
  subscription: Subscription
  refCount: number
}

const graphRegistry = createDbScopedRegistry<GraphEntry>()

function subscribeConversationGraph(workspaceId: string, listener: () => void): () => void {
  const { database, entry, isNew } = graphRegistry.acquire(workspaceId, () => ({
    graph: EMPTY_GRAPH,
    resolved: false,
    listeners: new Set<() => void>(),
    refCount: 0,
    subscription: { unsubscribe() {} } as Subscription,
  }))
  if (isNew) {
    entry.subscription = liveQuery(() =>
      database.conversations.where("workspaceId").equals(workspaceId).toArray()
    ).subscribe((posts) => {
      if (!graphRegistry.holds(database, workspaceId, entry)) return
      entry.graph = buildGraph(posts)
      entry.resolved = true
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
      graphRegistry.remove(database, workspaceId, entry)
    }
  }
}

export function useConversationGraph(workspaceId: string): ConversationGraph {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeConversationGraph(workspaceId, onChange),
    [workspaceId]
  )
  const getSnapshot = useCallback(() => graphRegistry.peek(workspaceId)?.graph ?? EMPTY_GRAPH, [workspaceId])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useConversationGraphReady(workspaceId: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeConversationGraph(workspaceId, onChange),
    [workspaceId]
  )
  const getSnapshot = useCallback(() => graphRegistry.peek(workspaceId)?.resolved ?? false, [workspaceId])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export interface StreamStructuralIndex {
  streamsById: Map<string, CachedStream>
  threadsByAnchorId: Map<string, CachedStream>
}

const structuralIndexCache = new WeakMap<CachedStream[], StreamStructuralIndex>()

function computeStructuralIndex(streams: CachedStream[]): StreamStructuralIndex {
  const cached = structuralIndexCache.get(streams)
  if (cached) return cached
  const streamsById = new Map<string, CachedStream>()
  const threadsByAnchorId = new Map<string, CachedStream>()
  for (const stream of streams) {
    streamsById.set(stream.id, stream)
    if (stream.type !== StreamTypes.THREAD) continue
    const anchorId = stream.parentAnchorId ?? stream.parentMessageId
    if (anchorId && !anchorId.startsWith("event_")) threadsByAnchorId.set(anchorId, stream)
  }
  const index = { streamsById, threadsByAnchorId }
  structuralIndexCache.set(streams, index)
  return index
}

export function useStreamStructuralIndex(workspaceId: string): StreamStructuralIndex {
  const streams = useWorkspaceStreams(workspaceId)
  return computeStructuralIndex(streams)
}

export function resolveParentConversationId(params: {
  conversationId: string
  anchorStreamId: string
  index: StreamStructuralIndex
  graph: ConversationGraph
}): string | null {
  const { conversationId, anchorStreamId, index, graph } = params
  const anchor = index.streamsById.get(anchorStreamId)
  const anchorId = anchor?.parentAnchorId ?? anchor?.parentMessageId
  if (!anchor || anchor.type !== StreamTypes.THREAD || !anchorId) return null
  const parentId =
    graph.conversationIdByMemberMessageId.get(anchorId) ?? graph.storedParentConversationId.get(conversationId)
  if (!parentId || parentId === conversationId) return null
  const parentPost = graph.conversationById.get(parentId)
  if (!parentPost || parentPost.conversation.messageIds.length === 0) return null
  return parentId
}

export function branchParentConversationId(
  conversationId: string,
  index: StreamStructuralIndex,
  graph: ConversationGraph
): string | null {
  const post = graph.conversationById.get(conversationId)
  if (!post) return null
  return resolveParentConversationId({ conversationId, anchorStreamId: post.conversation.streamId, index, graph })
}

interface BranchCandidate {
  thread: CachedStream
  childPost: CachedBoardPost
  forkMessageId: string
}

function branchCandidates(
  conversationId: string,
  forkCandidateIds: string[],
  index: StreamStructuralIndex,
  graph: ConversationGraph,
  seenConversationIds: Set<string>
): BranchCandidate[] {
  const out: BranchCandidate[] = []
  const seenChildIds = new Set<string>()
  const push = (thread: CachedStream | undefined, childPost: CachedBoardPost | undefined, forkMessageId: string) => {
    if (!thread || !childPost) return
    if (seenChildIds.has(childPost.id) || seenConversationIds.has(childPost.id)) return
    if (childPost.conversation.messageIds.length === 0) return
    seenChildIds.add(childPost.id)
    out.push({ thread, childPost, forkMessageId })
  }

  const seenFork = new Set<string>()
  for (const messageId of forkCandidateIds) {
    if (seenFork.has(messageId)) continue
    seenFork.add(messageId)
    const thread = index.threadsByAnchorId.get(messageId)
    push(thread, thread && graph.conversationByAnchorStreamId.get(thread.id), messageId)
  }

  for (const childId of graph.storedChildConversationIds.get(conversationId) ?? []) {
    const childPost = graph.conversationById.get(childId)
    if (!childPost) continue
    const thread = index.streamsById.get(childPost.conversation.streamId)
    if (!thread || thread.type !== StreamTypes.THREAD) continue
    const forkMessageId = thread.parentAnchorId ?? thread.parentMessageId
    if (!forkMessageId) continue
    push(thread, childPost, forkMessageId)
  }

  return out
}

function hasDeeperBranch(
  conversationId: string,
  memberMessageIds: string[],
  index: StreamStructuralIndex,
  graph: ConversationGraph,
  seenConversationIds: Set<string>
): boolean {
  return branchCandidates(conversationId, memberMessageIds, index, graph, seenConversationIds).length > 0
}

export function deriveBranchConversations(params: {
  conversationId: string
  memberMessageIds: string[]
  index: StreamStructuralIndex
  graph: ConversationGraph
  resolveMessages: (
    conversationId: string,
    memberMessageIds: string[]
  ) => { messages: RenderableMessage[]; hiddenCount: number }
  excludeThreadStreamIds?: Set<string>
  maxDepth?: number
}): BranchConversationView[] {
  const {
    conversationId,
    memberMessageIds,
    index,
    graph,
    resolveMessages,
    excludeThreadStreamIds,
    maxDepth = 2,
  } = params
  const walk = (
    parentConversationId: string,
    forkCandidateIds: string[],
    depth: number,
    seen: Set<string>
  ): BranchConversationView[] => {
    const out: BranchConversationView[] = []
    for (const { thread, childPost, forkMessageId: messageId } of branchCandidates(
      parentConversationId,
      forkCandidateIds,
      index,
      graph,
      seen
    )) {
      if (excludeThreadStreamIds?.has(thread.id)) continue
      const childConversationId = childPost.id
      const nextSeen = new Set(seen).add(childConversationId)
      const childMemberIds = childPost.conversation.messageIds
      const { messages, hiddenCount } = resolveMessages(childConversationId, childMemberIds)
      const settlingMessageIds = childPost.settlingMessageIds ?? []
      const markedMessages = settlingMessageIds.length
        ? applySettlingAll(messages, new Set(settlingMessageIds))
        : messages
      const title = effectiveConversationTitle(childPost.conversation, thread) || streamLabel(thread, "generic")
      const children = depth < maxDepth ? walk(childConversationId, childMemberIds, depth + 1, nextSeen) : []
      const overflow = depth >= maxDepth && hasDeeperBranch(childConversationId, childMemberIds, index, graph, nextSeen)
      out.push({
        conversationId: childConversationId,
        threadStreamId: thread.id,
        forkMessageId: messageId,
        title,
        displayDepth: depth,
        overflow,
        messages: markedMessages,
        memberMessageIds: [...new Set([...childMemberIds, ...markedMessages.map((m) => m.id)])],
        settlingMessageIds,
        hiddenCount,
        children,
      })
    }
    return out
  }
  return walk(conversationId, memberMessageIds, 1, new Set([conversationId]))
}

export function collectBranchThreadStreamIds(params: {
  conversationId: string
  memberMessageIds: string[]
  index: StreamStructuralIndex
  graph: ConversationGraph
  maxDepth?: number
}): string[] {
  const { conversationId, memberMessageIds, index, graph, maxDepth = 2 } = params
  const out = new Set<string>()
  const walk = (parentConversationId: string, forkCandidateIds: string[], depth: number, seen: Set<string>) => {
    if (depth > maxDepth) return
    for (const { thread, childPost } of branchCandidates(parentConversationId, forkCandidateIds, index, graph, seen)) {
      out.add(thread.id)
      const nextSeen = new Set(seen).add(childPost.id)
      if (depth < maxDepth) walk(childPost.id, childPost.conversation.messageIds, depth + 1, nextSeen)
    }
  }
  walk(conversationId, memberMessageIds, 1, new Set([conversationId]))
  return [...out]
}

export function deriveBranchProvenance(params: {
  conversationId: string
  anchorStreamId: string
  index: StreamStructuralIndex
  graph: ConversationGraph
}): { parentConversationId: string; title: string } | null {
  const parentId = resolveParentConversationId(params)
  if (!parentId) return null
  const parentPost = params.graph.conversationById.get(parentId)!
  const parentAnchor = params.index.streamsById.get(parentPost.conversation.streamId)
  const title =
    effectiveConversationTitle(parentPost.conversation, parentAnchor) ||
    (parentAnchor ? streamLabel(parentAnchor, "generic") : "conversation")
  return { parentConversationId: parentId, title }
}

export function __clearConversationGraphRegistry(): void {
  for (const entry of graphRegistry.all()) entry.subscription.unsubscribe()
  graphRegistry.clear()
}
