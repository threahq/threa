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
  RecallResult,
} from "@threahq/memory"
import type { UserPrincipal } from "../auth/key-service"
import { IngestRepository } from "../ingest/repository"
import { QueryRepository } from "./repository"

export interface MemoSearchQuery {
  query: string
  exact: boolean
  filters: Omit<MemoExplorerFilters, "streamIds" | "statuses">
  limit: number
}

export interface MemoWithPermalinks {
  detail: MemoExplorerDetail
  /** The source's link per source message id; a message ingested without one is absent. */
  permalinks: Map<string, string>
}

/** Memo reads for one user: every source stream of a returned memo is readable by that user under the record access rule. */
export class MemoQueryService {
  private readonly pool: Pool
  private readonly host: MemoryHost
  private readonly memoExplorerService: MemoExplorerService
  private readonly preparedRecall: PreparedRecall

  constructor(deps: {
    pool: Pool
    host: MemoryHost
    memoExplorerService: MemoExplorerService
    preparedRecall: PreparedRecall
  }) {
    this.pool = deps.pool
    this.host = deps.host
    this.memoExplorerService = deps.memoExplorerService
    this.preparedRecall = deps.preparedRecall
  }

  async search(principal: UserPrincipal, search: MemoSearchQuery): Promise<MemoExplorerResult[]> {
    const { permissions } = await this.permissionsFor(principal)
    if (permissions.accessibleStreamIds.length === 0) return []
    return this.memoExplorerService.search({ workspaceId: principal.workspaceId, permissions, ...search })
  }

  async recall(principal: UserPrincipal, query: string): Promise<RecallResult> {
    const { permissions, audience } = await this.permissionsFor(principal)
    return this.preparedRecall.recall({
      workspaceId: principal.workspaceId,
      invokingUserId: principal.userId,
      surface: "public_api",
      query,
      accessibleStreamIds: new Set(permissions.accessibleStreamIds),
      memoViewerUserId: principal.userId,
      memoAudience: audience,
      asker: undefined,
    })
  }

  async get(principal: UserPrincipal, memoId: string): Promise<MemoWithPermalinks | null> {
    const { permissions } = await this.permissionsFor(principal)
    const detail = await this.memoExplorerService.getById(principal.workspaceId, memoId, permissions)
    if (!detail) return null
    const permalinks = await IngestRepository.findMessagePermalinks(
      this.pool,
      principal.workspaceId,
      detail.sourceMessages.map((message) => message.id)
    )
    return { detail, permalinks }
  }

  private async permissionsFor(
    principal: UserPrincipal
  ): Promise<{ permissions: MemoExplorerPermissions; audience: MemoAudience }> {
    const accessibleStreamIds = await QueryRepository.listReadableStreamIds(
      this.pool,
      this.host.access,
      principal.workspaceId,
      principal.userId
    )
    const audience: MemoAudience = { kind: "users", userIds: [principal.userId] }
    return { permissions: { accessibleStreamIds, userId: principal.userId, audiences: [audience] }, audience }
  }
}
