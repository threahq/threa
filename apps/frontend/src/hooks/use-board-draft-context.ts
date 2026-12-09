import { useLiveQuery } from "dexie-react-hooks"
import { useMemo } from "react"
import { THREAD_ANCHORABLE_EVENT_TYPES } from "@threahq/types"
import { db, type CachedBoardPost } from "@/db"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"

export interface BoardDraftContext {
  boardPostMap: Map<string, CachedBoardPost>
  hostPostByMessageId: Map<string, CachedBoardPost>
  parentPostByBranchConversationId: Map<string, CachedBoardPost>
  loaded: boolean
}

const EMPTY_CONTEXT: BoardDraftContext = {
  boardPostMap: new Map(),
  hostPostByMessageId: new Map(),
  parentPostByBranchConversationId: new Map(),
  loaded: false,
}

export function draftScopesSignature(scopes: Iterable<string>): string {
  return [...new Set(scopes)].sort().join("|")
}

interface ScopeKeys {
  conversationIdKey: string
  branchConversationIdKey: string
  subtopicMessageIdKey: string
}

function scopeKeys(scopesSignature: string): ScopeKeys {
  const conversationIds = new Set<string>()
  const branchConversationIds = new Set<string>()
  const subtopicMessageIds = new Set<string>()
  for (const scope of scopesSignature.split("|")) {
    const parsed = parseBoardDraftKey(scope)
    if (!parsed) continue
    if (parsed.kind === "subtopic") subtopicMessageIds.add(parsed.messageId)
    else conversationIds.add(parsed.conversationId)
    if (parsed.kind === "branch-reply") branchConversationIds.add(parsed.conversationId)
  }
  return {
    conversationIdKey: [...conversationIds].sort().join(","),
    branchConversationIdKey: [...branchConversationIds].sort().join(","),
    subtopicMessageIdKey: [...subtopicMessageIds].sort().join(","),
  }
}

async function loadBoardDraftContext(workspaceId: string, keys: ScopeKeys): Promise<BoardDraftContext> {
  const { conversationIdKey, branchConversationIdKey, subtopicMessageIdKey } = keys
  if (!conversationIdKey && !subtopicMessageIdKey) return { ...EMPTY_CONTEXT, loaded: true }

  const convIds = conversationIdKey ? conversationIdKey.split(",") : []
  const branchIds = new Set(branchConversationIdKey ? branchConversationIdKey.split(",") : [])
  const referencedRows =
    convIds.length > 0 ? await db.conversations.bulkGet(convIds.map((id) => [workspaceId, id])) : []
  const referenced = referencedRows.filter((row): row is CachedBoardPost => row !== undefined)

  const forkMessageIds = new Set(subtopicMessageIdKey ? subtopicMessageIdKey.split(",") : [])
  const branchPosts = referenced.filter((row) => branchIds.has(row.id))
  const threadRows =
    branchPosts.length > 0
      ? await db.streams.bulkGet(branchPosts.map((row) => [workspaceId, row.conversation.streamId]))
      : []
  const forkByBranchConversationId = new Map<string, string>()
  branchPosts.forEach((row, i) => {
    const forkAnchorId = threadRows[i]?.parentAnchorId ?? threadRows[i]?.parentMessageId
    if (forkAnchorId) {
      forkByBranchConversationId.set(row.id, forkAnchorId)
      forkMessageIds.add(forkAnchorId)
    }
  })

  const hostPostByMessageId = new Map<string, CachedBoardPost>()
  let hostRows: CachedBoardPost[] = []
  if (forkMessageIds.size > 0) {
    hostRows = (
      await db.conversations
        .where("conversation.messageIds")
        .anyOf([...forkMessageIds])
        .distinct()
        .toArray()
    ).filter((row) => row.workspaceId === workspaceId)
    for (const post of hostRows) {
      for (const id of post.conversation.messageIds ?? []) {
        if (forkMessageIds.has(id)) hostPostByMessageId.set(id, post)
      }
    }
  }
  const parentPostByBranchConversationId = new Map<string, CachedBoardPost>()
  for (const [branchId, forkId] of forkByBranchConversationId) {
    const host = hostPostByMessageId.get(forkId)
    if (host) parentPostByBranchConversationId.set(branchId, host)
  }

  const boardPostMap = new Map<string, CachedBoardPost>()
  for (const post of [...referenced, ...hostRows]) boardPostMap.set(post.id, post)
  return { boardPostMap, hostPostByMessageId, parentPostByBranchConversationId, loaded: true }
}

const RETAINED_CONTEXTS = 8
const lastResolved = new Map<string, unknown>()

function rememberResolved<T>(key: string, value: T): T {
  lastResolved.delete(key)
  lastResolved.set(key, value)
  if (lastResolved.size > RETAINED_CONTEXTS) {
    const oldest = lastResolved.keys().next()
    if (!oldest.done) lastResolved.delete(oldest.value)
  }
  return value
}

function recallResolved<T>(key: string, empty: T): T {
  const held = lastResolved.get(key)
  return held === undefined ? empty : (held as T)
}

export function resetDraftContextCache(): void {
  lastResolved.clear()
}

function stamp<T>(key: string, value: T): { key: string; value: T } {
  return { key, value }
}

function readStamped<T>(live: { key: string; value: T } | undefined, key: string, empty: T): T {
  if (live?.key === key) return live.value
  return recallResolved(key, empty)
}

export function useBoardDraftContext(workspaceId: string, scopesSignature: string): BoardDraftContext {
  const keys = useMemo(() => scopeKeys(scopesSignature), [scopesSignature])
  const retentionKey = `${workspaceId}|board|${scopesSignature}`
  const live = useLiveQuery(
    async () => stamp(retentionKey, rememberResolved(retentionKey, await loadBoardDraftContext(workspaceId, keys))),
    [workspaceId, keys]
  )
  return readStamped(live, retentionKey, EMPTY_CONTEXT)
}

export interface ThreadAnchorContext {
  streamByAnchorId: Map<string, { streamId: string; anchorId: string }>
  conversationIdByAnchorId: Map<string, string>
  loaded: boolean
}

const EMPTY_ANCHOR_CONTEXT: ThreadAnchorContext = {
  streamByAnchorId: new Map(),
  conversationIdByAnchorId: new Map(),
  loaded: false,
}

async function loadThreadAnchorContext(workspaceId: string, anchorIdKey: string): Promise<ThreadAnchorContext> {
  if (!anchorIdKey) return { ...EMPTY_ANCHOR_CONTEXT, loaded: true }
  const anchorIds = anchorIdKey.split("|")

  const streamByAnchorId = new Map<string, { streamId: string; anchorId: string }>()
  const messageRows = await db.events
    .where("[workspaceId+payload.messageId]")
    .anyOf(anchorIds.map((id) => [workspaceId, id]))
    .toArray()
  for (const event of messageRows) {
    if (event.eventType !== "message_created") continue
    const messageId = (event.payload as { messageId?: string }).messageId
    if (messageId) streamByAnchorId.set(messageId, { streamId: event.streamId, anchorId: messageId })
  }
  const cardRows = await db.events.bulkGet(anchorIds.map((id) => [workspaceId, id]))
  for (const event of cardRows) {
    if (!event || !THREAD_ANCHORABLE_EVENT_TYPES.includes(event.eventType)) continue
    streamByAnchorId.set(event.id, { streamId: event.streamId, anchorId: event.id })
  }

  const conversationIdByAnchorId = new Map<string, string>()
  const conversationRows = await db.conversationMessages.bulkGet(anchorIds.map((id) => [workspaceId, id]))
  for (const row of conversationRows) {
    if (row) conversationIdByAnchorId.set(row.messageId, row.conversationId)
  }

  return { streamByAnchorId, conversationIdByAnchorId, loaded: true }
}

export function useThreadAnchorContext(workspaceId: string, anchorIdsSignature: string): ThreadAnchorContext {
  const retentionKey = `${workspaceId}|thread|${anchorIdsSignature}`
  const live = useLiveQuery(
    async () =>
      stamp(
        retentionKey,
        rememberResolved(retentionKey, await loadThreadAnchorContext(workspaceId, anchorIdsSignature))
      ),
    [workspaceId, anchorIdsSignature]
  )
  return readStamped(live, retentionKey, EMPTY_ANCHOR_CONTEXT)
}
