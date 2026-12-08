import type { Pool } from "pg"
import {
  ConversationRepository,
  type Conversation,
  type MemoAudience,
  type MemoExplorerDetail,
  type MemoExplorerFilters,
  type MemoExplorerPermissions,
  type MemoExplorerResult,
  type MemoExplorerService,
  type MemoryHost,
  type PreparedRecall,
  type RecalledMemo,
  type RecallResult,
  type SearchClustersResponse,
  type SearchParams,
  type SearchService,
} from "@threahq/memory"
import { RecordMessageRepository, RecordStreamRepository, type RecordMessage, type RecordStream } from "@threahq/record"
import { AuthorTypes, type StreamType } from "@threahq/types"
import type { UserPrincipal } from "../auth/key-service"
import { IngestRepository } from "../ingest/repository"
import { QueryRepository } from "./repository"

/** The most messages a conversation read returns, oldest first. */
export const CONVERSATION_MESSAGE_LIMIT = 100

export interface MemoSearchQuery {
  query: string
  exact: boolean
  filters: Omit<MemoExplorerFilters, "streamIds" | "statuses">
  limit: number
}

/** The person an action item names as its owner, with their name; null when it names nobody or nobody the host can name. */
export type Owned<T> = T & { owner: { id: string; name: string } | null }

export interface MemoWithPermalinks {
  detail: Owned<MemoExplorerDetail>
  /** The source's link per source message id; a message ingested without one is absent. */
  permalinks: Map<string, string>
}

export type MessageSearchQuery = Omit<SearchParams, "workspaceId" | "permissions" | "skipEmbedding">

interface StreamRef {
  id: string
  type: StreamType
  name: string | null
}

/** The stream something lives in, and the channel it hangs under when that stream is a thread. */
export interface StreamLocation {
  stream: StreamRef | null
  /** The channel a thread hangs under; null when the stream is not a thread. */
  rootStream: StreamRef | null
}

/** Where a message hit came from, so a reader can name it and open it in its source. */
export interface HitSource extends StreamLocation {
  /** The source's link to the message; null when it was ingested without one. */
  permalink: string | null
  authorName: string | null
}

export interface ConversationListQuery {
  /** Narrows to this stream's root and the threads under it; a thread id narrows to its root. */
  streamId?: string
  limit: number
  after?: { lastActivityAt: Date; id: string }
}

export type LocatedConversation = Conversation & StreamLocation

export interface ConversationPage {
  conversations: LocatedConversation[]
  hasMore: boolean
}

export interface ConversationMessage {
  message: RecordMessage
  authorName: string | null
  /** The source's link to the message; null when it was ingested without one. */
  permalink: string | null
}

export interface ConversationWithMessages {
  conversation: LocatedConversation
  /** The oldest readable messages, at most {@link CONVERSATION_MESSAGE_LIMIT}. */
  messages: ConversationMessage[]
  hasMoreMessages: boolean
}

export interface MessageSearchAnswer {
  search: Omit<SearchClustersResponse, "memos"> & { memos: Owned<MemoExplorerResult>[] }
  /** Keyed by message id, for every hit in `results` and in every cluster. */
  sources: Map<string, HitSource>
}

function locateIn(streams: Map<string, RecordStream>, streamId: string): StreamLocation {
  const ref = (id: string | null | undefined): StreamRef | null => {
    const stream = id ? streams.get(id) : undefined
    return stream ? { id: stream.id, type: stream.type, name: stream.displayName ?? stream.slug } : null
  }
  return { stream: ref(streamId), rootStream: ref(streams.get(streamId)?.rootStreamId) }
}

/** Reads for one user: every stream a returned memo, message or conversation comes from is readable by that user under the record access rule. */
export class MemoQueryService {
  private readonly pool: Pool
  private readonly host: MemoryHost
  private readonly memoExplorerService: MemoExplorerService
  private readonly preparedRecall: PreparedRecall
  private readonly searchService: SearchService

  constructor(deps: {
    pool: Pool
    host: MemoryHost
    memoExplorerService: MemoExplorerService
    preparedRecall: PreparedRecall
    searchService: SearchService
  }) {
    this.pool = deps.pool
    this.host = deps.host
    this.memoExplorerService = deps.memoExplorerService
    this.preparedRecall = deps.preparedRecall
    this.searchService = deps.searchService
  }

  /** Threa's search-page pipeline over the streams the user may read. */
  async searchMessages(principal: UserPrincipal, query: MessageSearchQuery): Promise<MessageSearchAnswer> {
    // The pipeline filters only its message leg by type; its conversation and memo legs read every stream handed in.
    const { permissions } = await this.permissionsFor(principal, query.filters?.streamTypes)
    const search = await this.searchService.searchClusters({
      workspaceId: principal.workspaceId,
      permissions: { accessibleStreamIds: permissions.accessibleStreamIds, userId: principal.userId },
      ...query,
    })
    const { workspaceId } = principal
    const hits = [...search.results, ...search.clusters.flatMap((cluster) => cluster.hits)]
    const [memos, permalinks, authorNames, locate] = await Promise.all([
      this.withOwners(workspaceId, search.memos, (result) => result.memo.ownerUserId),
      IngestRepository.findMessagePermalinks(this.pool, workspaceId, [...new Set(hits.map((hit) => hit.id))]),
      this.host.actors.displayNames(
        this.pool,
        workspaceId,
        hits.map((hit) => ({ kind: hit.authorType, id: hit.authorId }))
      ),
      this.locator(
        workspaceId,
        hits.map((hit) => hit.streamId)
      ),
    ])
    const sources = new Map(
      hits.map((hit): [string, HitSource] => [
        hit.id,
        {
          permalink: permalinks.get(hit.id) ?? null,
          authorName: authorNames.get(hit.authorId) ?? null,
          ...locate(hit.streamId),
        },
      ])
    )
    return { search: { ...search, memos }, sources }
  }

  /** The conversations in streams the user may read, newest activity first; null when `streamId` names no stream they may read. */
  async listConversations(principal: UserPrincipal, query: ConversationListQuery): Promise<ConversationPage | null> {
    const { workspaceId, userId } = principal
    let rootStreamId: string | undefined
    if (query.streamId !== undefined) {
      const stream = await RecordStreamRepository.findById(this.pool, workspaceId, query.streamId)
      if (!stream) return null
      rootStreamId = stream.rootStreamId ?? stream.id
    }
    const readable = await QueryRepository.listReadableStreamIds(this.pool, this.host.access, workspaceId, userId, {
      rootStreamId,
    })
    if (query.streamId !== undefined && !readable.includes(query.streamId)) return null
    const rows = await ConversationRepository.findPageInStreams(this.pool, workspaceId, readable, {
      limit: query.limit + 1,
      after: query.after,
    })
    const page = rows.slice(0, query.limit)
    const locate = await this.locator(
      workspaceId,
      page.map((conversation) => conversation.streamId)
    )
    return {
      conversations: page.map((conversation) => ({ ...conversation, ...locate(conversation.streamId) })),
      hasMore: rows.length > query.limit,
    }
  }

  /** The conversation and its oldest messages; null when it is missing, unreadable, or every message is deleted. */
  async getConversation(principal: UserPrincipal, conversationId: string): Promise<ConversationWithMessages | null> {
    const { workspaceId, userId } = principal
    const conversation = await ConversationRepository.findById(this.pool, workspaceId, conversationId)
    if (!conversation) return null
    const streams = await this.streamsWithRoots(workspaceId, [conversation.streamId])
    const stream = streams.get(conversation.streamId)
    if (!stream) return null
    // A conversation spans its root and the threads under it, so every stream under that root bounds its messages.
    const readable = await QueryRepository.listReadableStreamIds(this.pool, this.host.access, workspaceId, userId, {
      rootStreamId: stream.rootStreamId ?? stream.id,
    })
    if (!readable.includes(conversation.streamId)) return null
    const found = await RecordMessageRepository.findByIdsInStreams(
      this.pool,
      workspaceId,
      conversation.messageIds,
      readable
    )
    if (found.size === 0) return null
    const ordered = [...found.values()].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1)
    )
    const page = ordered.slice(0, CONVERSATION_MESSAGE_LIMIT)
    const [authorNames, permalinks] = await Promise.all([
      this.host.actors.displayNames(
        this.pool,
        workspaceId,
        page.map((message) => ({ kind: message.authorType, id: message.authorId }))
      ),
      IngestRepository.findMessagePermalinks(
        this.pool,
        workspaceId,
        page.map((message) => message.id)
      ),
    ])
    return {
      conversation: { ...conversation, ...locateIn(streams, conversation.streamId) },
      messages: page.map((message) => ({
        message,
        authorName: authorNames.get(message.authorId) ?? null,
        permalink: permalinks.get(message.id) ?? null,
      })),
      hasMoreMessages: ordered.length > page.length,
    }
  }

  /** Names each stream, and the channel it hangs under when it is a thread, from one lookup of the streams and their roots. */
  private async locator(workspaceId: string, streamIds: string[]): Promise<(streamId: string) => StreamLocation> {
    const streams = await this.streamsWithRoots(workspaceId, streamIds)
    return (streamId) => locateIn(streams, streamId)
  }

  private async streamsWithRoots(workspaceId: string, streamIds: string[]): Promise<Map<string, RecordStream>> {
    const streams = await RecordStreamRepository.findByIds(this.pool, workspaceId, [...new Set(streamIds)])
    const rootIds = new Set(streams.flatMap((stream) => stream.rootStreamId ?? []))
    const roots = await RecordStreamRepository.findByIds(this.pool, workspaceId, [...rootIds])
    return new Map([...streams, ...roots].map((stream) => [stream.id, stream]))
  }

  async search(principal: UserPrincipal, search: MemoSearchQuery): Promise<Owned<MemoExplorerResult>[]> {
    const { permissions } = await this.permissionsFor(principal)
    if (permissions.accessibleStreamIds.length === 0) return []
    const results = await this.memoExplorerService.search({
      workspaceId: principal.workspaceId,
      permissions,
      ...search,
    })
    return this.withOwners(principal.workspaceId, results, (result) => result.memo.ownerUserId)
  }

  async recall(
    principal: UserPrincipal,
    query: string
  ): Promise<Omit<RecallResult, "memos"> & { memos: Owned<RecalledMemo>[] }> {
    const { permissions, audience } = await this.permissionsFor(principal)
    const result = await this.preparedRecall.recall({
      workspaceId: principal.workspaceId,
      invokingUserId: principal.userId,
      surface: "public_api",
      query,
      accessibleStreamIds: new Set(permissions.accessibleStreamIds),
      memoViewerUserId: principal.userId,
      memoAudience: audience,
      asker: undefined,
    })
    return { ...result, memos: await this.withOwners(principal.workspaceId, result.memos, (memo) => memo.ownerUserId) }
  }

  async get(principal: UserPrincipal, memoId: string): Promise<MemoWithPermalinks | null> {
    const { permissions } = await this.permissionsFor(principal)
    const found = await this.memoExplorerService.getById(principal.workspaceId, memoId, permissions)
    if (!found) return null
    const [detail] = await this.withOwners(principal.workspaceId, [found], (result) => result.memo.ownerUserId)
    const permalinks = await IngestRepository.findMessagePermalinks(
      this.pool,
      principal.workspaceId,
      found.sourceMessages.map((message) => message.id)
    )
    return { detail: detail!, permalinks }
  }

  /** Names every owner in one lookup through the host's actor directory; an owner it cannot name keeps only the id on the memo. */
  private async withOwners<T>(
    workspaceId: string,
    items: T[],
    ownerOf: (item: T) => string | null
  ): Promise<Owned<T>[]> {
    const ids = [...new Set(items.map(ownerOf).filter((id): id is string => id !== null))]
    const names =
      ids.length > 0
        ? await this.host.actors.displayNames(
            this.pool,
            workspaceId,
            ids.map((id) => ({ kind: AuthorTypes.USER, id }))
          )
        : new Map<string, string>()
    return items.map((item) => {
      const id = ownerOf(item)
      const name = id === null ? undefined : names.get(id)
      return { ...item, owner: name === undefined ? null : { id: id!, name } }
    })
  }

  private async permissionsFor(
    principal: UserPrincipal,
    streamTypes?: StreamType[]
  ): Promise<{ permissions: MemoExplorerPermissions; audience: MemoAudience }> {
    const accessibleStreamIds = await QueryRepository.listReadableStreamIds(
      this.pool,
      this.host.access,
      principal.workspaceId,
      principal.userId,
      { streamTypes }
    )
    const audience: MemoAudience = { kind: "users", userIds: [principal.userId] }
    return { permissions: { accessibleStreamIds, userId: principal.userId, audiences: [audience] }, audience }
  }
}
