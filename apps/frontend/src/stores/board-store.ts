import Dexie from "dexie"
import { useLiveQuery } from "dexie-react-hooks"
import { db, getActiveDb, type CachedBoardPost, type ThreaDatabase } from "@/db"
import { deleteConversationMessages, pruneConversationMessagesToMembership } from "./conversation-messages-store"
import type { AttachmentSummary, BoardPost, BoardScopeStreamType, ConversationWithStaleness } from "@threahq/types"
import { mergeConversationByTitleRevision } from "@/lib/title-merge"

function lastActivityMs(conversation: { lastActivityAt: string }): number {
  const ms = Date.parse(conversation.lastActivityAt)
  return Number.isNaN(ms) ? 0 : ms
}

function toCached(workspaceId: string, post: BoardPost, status?: "pending"): CachedBoardPost {
  return {
    ...post,
    id: post.conversation.id,
    workspaceId,
    _lastActivityMs: lastActivityMs(post.conversation),
    _cachedAt: Date.now(),
    _status: status,
  }
}

export function useBoardPosts(workspaceId: string, opts?: { enabled?: boolean }): CachedBoardPost[] | undefined {
  const enabled = opts?.enabled ?? true
  const result = useLiveQuery(
    async () => ({
      forWorkspaceId: workspaceId,
      forEnabled: enabled,
      rows: enabled
        ? await db.conversations
            .where("[workspaceId+_lastActivityMs]")
            .between([workspaceId, Dexie.minKey], [workspaceId, Dexie.maxKey])
            .reverse()
            .toArray()
        : [],
    }),
    [workspaceId, enabled]
  )
  if (!result || result.forWorkspaceId !== workspaceId || result.forEnabled !== enabled) return undefined
  return result.rows
}

export function useBoardPost(workspaceId: string, conversationId: string | null): CachedBoardPost | null | undefined {
  const result = useLiveQuery(async () => {
    if (!conversationId) return null
    return {
      forWorkspaceId: workspaceId,
      forConversationId: conversationId,
      post: (await db.conversations.get([workspaceId, conversationId])) ?? null,
    }
  }, [workspaceId, conversationId])
  if (!conversationId) return result === undefined ? undefined : null
  if (!result || result.forWorkspaceId !== workspaceId || result.forConversationId !== conversationId) return undefined
  return result.post
}

const openingLeft = (
  { openingMessage }: Pick<BoardPost, "openingMessage">,
  { messageIds }: ConversationWithStaleness
): boolean => openingMessage !== null && Array.isArray(messageIds) && !messageIds.includes(openingMessage.id)

export async function seedBoardPosts(
  workspaceId: string,
  posts: BoardPost[],
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  if (posts.length === 0) return
  await database.transaction("rw", database.conversations, async () => {
    const incoming = posts.map((post) => toCached(workspaceId, post))
    const existing = await database.conversations.bulkGet(incoming.map((post) => [workspaceId, post.id]))
    await database.conversations.bulkPut(
      incoming.map((post, index) => {
        const cached = existing[index]
        if (!cached) return post
        if (cached.conversation.updatedAt > post.conversation.updatedAt) {
          if (openingLeft(post, cached.conversation)) return cached
          return { ...post, conversation: cached.conversation, _lastActivityMs: cached._lastActivityMs }
        }
        return { ...post, conversation: mergeConversationByTitleRevision(cached.conversation, post.conversation) }
      })
    )
  })
}

export interface OptimisticBoardPostInput {
  conversationId: string
  messageId: string
  streamId: string
  authorId: string
  contentMarkdown: string
  rootStreamId: string
  rootStreamType: BoardScopeStreamType
  createdAt: string
  attachments?: AttachmentSummary[]
}

function buildOptimisticPost(workspaceId: string, input: OptimisticBoardPostInput): BoardPost {
  const conversation: ConversationWithStaleness = {
    id: input.conversationId,
    streamId: input.streamId,
    workspaceId,
    messageIds: [input.messageId],
    participantIds: [input.authorId],
    secondaryMessageIds: [],
    topicSummary: null,
    summary: null,
    completenessScore: 1,
    confidence: 1,
    status: "active",
    parentConversationId: null,
    lastActivityAt: input.createdAt,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    temporalStaleness: 0,
    effectiveCompleteness: 1,
  }
  return {
    conversation,
    openingMessage: {
      id: input.messageId,
      streamId: input.streamId,
      authorId: input.authorId,
      authorType: "user",
      contentMarkdown: input.contentMarkdown,
      reactions: {},
      attachments: input.attachments ?? [],
      linkPreviews: [],
      createdAt: input.createdAt,
      editedAt: null,
    },
    recentMessages: [],
    totalReplies: 0,
    streamIds: [input.streamId],
    settlingMessageIds: [],
    isMine: true,
    rootStreamId: input.rootStreamId,
    rootStreamType: input.rootStreamType,
    rootArchived: false,
  }
}

export async function putOptimisticBoardPost(workspaceId: string, input: OptimisticBoardPostInput): Promise<void> {
  const post = buildOptimisticPost(workspaceId, input)
  await db.transaction("rw", db.conversations, async () => {
    if (await db.conversations.get([workspaceId, input.conversationId])) return
    await db.conversations.put(toCached(workspaceId, post, "pending"))
  })
}

export async function reconcileOptimisticBoardPost(
  workspaceId: string,
  input: OptimisticBoardPostInput,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const post = buildOptimisticPost(workspaceId, input)
  await database.transaction("rw", database.conversations, async () => {
    const existing = await database.conversations.get([workspaceId, input.conversationId])
    if (!existing) return
    if (existing._status === "pending") {
      await database.conversations.put(toCached(workspaceId, post, "pending"))
      return
    }
    await database.conversations.put({
      ...existing,
      openingMessage: post.openingMessage,
      rootStreamId: input.rootStreamId,
      rootStreamType: input.rootStreamType,
      conversation: { ...existing.conversation, streamId: input.streamId },
    })
  })
}

export async function deleteOptimisticBoardPost(workspaceId: string, conversationId: string): Promise<void> {
  await db.transaction("rw", db.conversations, async () => {
    const existing = await db.conversations.get([workspaceId, conversationId])
    if (existing?._status === "pending") await db.conversations.delete([workspaceId, conversationId])
  })
}

export async function addBoardConversationStream(
  workspaceId: string,
  conversationId: string,
  streamId: string
): Promise<void> {
  if (!(await hasBoardRow(workspaceId, conversationId))) return
  await db.transaction("rw", db.conversations, async () => {
    const existing = await db.conversations.get([workspaceId, conversationId])
    if (!existing) return
    const streamIds = existing.streamIds ?? []
    if (streamIds.includes(streamId)) return
    await db.conversations.put({ ...existing, streamIds: [...streamIds, streamId] })
  })
}

async function hasBoardRow(workspaceId: string, conversationId: string): Promise<boolean> {
  return (await db.conversations.where(":id").equals([workspaceId, conversationId]).count()) > 0
}

export async function mergeBoardConversation(
  workspaceId: string,
  conversationId: string,
  conversation: ConversationWithStaleness,
  settlingMessageIds?: string[]
): Promise<boolean> {
  const emptied = Array.isArray(conversation.messageIds) && conversation.messageIds.length === 0
  if (!emptied && !(await hasBoardRow(workspaceId, conversationId))) return false
  return db.transaction("rw", db.conversations, async () => {
    if (emptied) {
      await db.conversations.delete([workspaceId, conversationId])
      Dexie.ignoreTransaction(() => void deleteConversationMessages(workspaceId, conversationId))
      return true
    }
    const existing = await db.conversations.get([workspaceId, conversationId])
    if (!existing) return false
    const memberIds = Array.isArray(conversation.messageIds) ? new Set(conversation.messageIds) : null
    const recentMessages = memberIds
      ? existing.recentMessages.filter((m) => memberIds.has(m.id))
      : existing.recentMessages
    if (memberIds) {
      Dexie.ignoreTransaction(() => void pruneConversationMessagesToMembership(workspaceId, conversationId, memberIds))
    }
    const mergedConversation = mergeConversationByTitleRevision(existing.conversation, conversation)
    await db.conversations.put({
      ...existing,
      conversation: mergedConversation,
      recentMessages,
      settlingMessageIds:
        settlingMessageIds ??
        (memberIds
          ? (existing.settlingMessageIds ?? []).filter((id) => memberIds.has(id))
          : (existing.settlingMessageIds ?? [])),
      _lastActivityMs: lastActivityMs(conversation),
      _cachedAt: Date.now(),
      _status: undefined,
    })
    return !openingLeft(existing, conversation)
  })
}

async function boardRowsForStreams(workspaceId: string, streamIds: readonly string[]): Promise<CachedBoardPost[]> {
  const ids = new Set(streamIds)
  const rows = await db.conversations.where("workspaceId").equals(workspaceId).toArray()
  return rows.filter(
    (row) => ids.has(row.rootStreamId ?? row.conversation.streamId) || ids.has(row.conversation.streamId)
  )
}

export async function setBoardRootArchived(
  workspaceId: string,
  streamIds: readonly string[],
  archived: boolean
): Promise<void> {
  await db.transaction("rw", db.conversations, async () => {
    const rows = await boardRowsForStreams(workspaceId, streamIds)
    const changed = rows.filter((row) => (row.rootArchived === true) !== archived)
    if (changed.length === 0) return
    await db.conversations.bulkPut(changed.map((row) => ({ ...row, rootArchived: archived })))
  })
}

export async function removeBoardConversationsForStream(workspaceId: string, streamId: string): Promise<void> {
  await db.transaction("rw", db.conversations, async () => {
    const rows = await boardRowsForStreams(workspaceId, [streamId])
    if (rows.length === 0) return
    await db.conversations.bulkDelete(rows.map((row) => [workspaceId, row.id]))
  })
}
