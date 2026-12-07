import type { Pool } from "pg"
import type {
  MemoAudience,
  MemoExplorerDetail,
  MemoExplorerFilters,
  MemoExplorerPermissions,
  MemoExplorerResult,
  MemoExplorerService,
  MemoryHost,
  PreparedRecall,
  RecalledMemo,
  RecallResult,
  SearchClustersResponse,
  SearchParams,
  SearchService,
} from "@threahq/memory"
import { RecordStreamRepository, type RecordStream } from "@threahq/record"
import { AuthorTypes, type StreamType } from "@threahq/types"
import type { UserPrincipal } from "../auth/key-service"
import { IngestRepository } from "../ingest/repository"
import { QueryRepository } from "./repository"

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

/** Where a message hit came from, so a reader can name it and open it in its source. */
export interface HitSource {
  /** The source's link to the message; null when it was ingested without one. */
  permalink: string | null
  authorName: string | null
  stream: StreamRef | null
  /** The channel a thread hangs under; null when the hit's stream is not a thread. */
  rootStream: StreamRef | null
}

export interface MessageSearchAnswer {
  search: Omit<SearchClustersResponse, "memos"> & { memos: Owned<MemoExplorerResult>[] }
  /** Keyed by message id, for every hit in `results` and in every cluster. */
  sources: Map<string, HitSource>
}

/** Memo reads for one user: every source stream of a returned memo is readable by that user under the record access rule. */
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
    const [memos, permalinks, authorNames, streams] = await Promise.all([
      this.withOwners(workspaceId, search.memos, (result) => result.memo.ownerUserId),
      IngestRepository.findMessagePermalinks(this.pool, workspaceId, [...new Set(hits.map((hit) => hit.id))]),
      this.host.actors.displayNames(
        this.pool,
        workspaceId,
        hits.map((hit) => ({ kind: hit.authorType, id: hit.authorId }))
      ),
      this.streamsWithRoots(
        workspaceId,
        hits.map((hit) => hit.streamId)
      ),
    ])
    const streamRef = (id: string | null | undefined): StreamRef | null => {
      const stream = id ? streams.get(id) : undefined
      return stream ? { id: stream.id, type: stream.type, name: stream.displayName ?? stream.slug } : null
    }
    const sources = new Map(
      hits.map((hit): [string, HitSource] => [
        hit.id,
        {
          permalink: permalinks.get(hit.id) ?? null,
          authorName: authorNames.get(hit.authorId) ?? null,
          stream: streamRef(hit.streamId),
          rootStream: streamRef(streams.get(hit.streamId)?.rootStreamId),
        },
      ])
    )
    return { search: { ...search, memos }, sources }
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
      streamTypes
    )
    const audience: MemoAudience = { kind: "users", userIds: [principal.userId] }
    return { permissions: { accessibleStreamIds, userId: principal.userId, audiences: [audience] }, audience }
  }
}
