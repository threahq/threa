import type { Pool } from "pg"
import { StreamTypes, isOpenVisibility } from "@threahq/types"
import { BotChannelAccessRepository } from "./repository"
import { isStreamReadableAsOwner } from "./read-as-owner"
import { SearchRepository, resolveUserAccessibleStreamIds } from "../search"
import { StreamRepository, resolveEffectiveAccessStream, type Stream } from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import type { ArchiveStatus } from "@threahq/record"

const ACTIVE_AND_ARCHIVED: ArchiveStatus[] = ["active", "archived"]

interface BotChannelServiceDeps {
  pool: Pool
}

export class BotChannelService {
  private pool: Pool

  constructor(deps: BotChannelServiceDeps) {
    this.pool = deps.pool
  }

  async getActionableStreamIdsForBot(workspaceId: string, botId: string): Promise<string[]> {
    const claimedIds = await this.getClaimedStreamIds(workspaceId, botId)
    return StreamRepository.filterEffectivelyActiveIds(this.pool, workspaceId, claimedIds)
  }

  async getAccessibleStreamIdsForBot(workspaceId: string, botId: string): Promise<string[]> {
    const readAsOwnerId = await BotChannelAccessRepository.getReadAsOwnerDelegate(this.pool, workspaceId, botId)
    const [claimedIds, ownerReadableIds] = await Promise.all([
      this.getClaimedStreamIds(workspaceId, botId),
      readAsOwnerId ? this.getOwnerReadableStreamIds(workspaceId, readAsOwnerId) : [],
    ])
    return [...new Set([...claimedIds, ...ownerReadableIds])]
  }

  private async getClaimedStreamIds(workspaceId: string, botId: string): Promise<string[]> {
    const [publicStreamIds, grantedStreamIds] = await Promise.all([
      SearchRepository.getPublicStreams(this.pool, workspaceId, { archiveStatus: ACTIVE_AND_ARCHIVED }),
      BotChannelAccessRepository.getGrantedStreamIds(this.pool, workspaceId, botId, {
        archiveStatus: ACTIVE_AND_ARCHIVED,
      }),
    ])

    const grantedWithThreads =
      grantedStreamIds.length > 0
        ? await SearchRepository.expandStreamIdsWithThreads(this.pool, workspaceId, grantedStreamIds)
        : []

    return [...new Set([...publicStreamIds, ...grantedWithThreads])]
  }

  private async getOwnerReadableStreamIds(workspaceId: string, ownerUserId: string): Promise<string[]> {
    const ownerReadableIds = await resolveUserAccessibleStreamIds(this.pool, workspaceId, ownerUserId, {
      archiveStatus: ACTIVE_AND_ARCHIVED,
    })
    return E2eStreamsRepository.excludeE2eRootedStreamIds(
      this.pool,
      ownerReadableIds.map((streamId) => ({ workspaceId, streamId }))
    )
  }

  async isStreamActionableForBot(workspaceId: string, botId: string, streamId: string): Promise<boolean> {
    const stream = await StreamRepository.findById(this.pool, workspaceId, streamId)
    if (!stream) return false
    if (await StreamRepository.isEffectivelyArchived(this.pool, workspaceId, stream.id)) return false
    return this.hasClaim(workspaceId, botId, stream)
  }

  async isStreamAccessibleForBot(workspaceId: string, botId: string, streamId: string): Promise<boolean> {
    const stream = await StreamRepository.findById(this.pool, workspaceId, streamId)
    if (stream && (await this.hasClaim(workspaceId, botId, stream))) return true
    return isStreamReadableAsOwner(this.pool, workspaceId, botId, streamId)
  }

  private async hasClaim(workspaceId: string, botId: string, stream: Stream): Promise<boolean> {
    const effective = await resolveEffectiveAccessStream(this.pool, stream)
    const rootResolved = !stream.rootStreamId || effective.id === stream.rootStreamId
    if (rootResolved && isOpenVisibility(effective.visibility)) return true

    const inheritsAccess = stream.type === StreamTypes.THREAD || stream.type === StreamTypes.DOC
    const grantStreamId = inheritsAccess && stream.rootStreamId ? stream.rootStreamId : stream.id

    return BotChannelAccessRepository.hasGrant(this.pool, workspaceId, botId, grantStreamId)
  }
}
