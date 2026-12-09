import type { Pool } from "pg"
import type { Querier } from "../../db"
import { StreamConnectionStates } from "@threahq/types"
import { QueueRepository } from "@threahq/backend-common"
import { JobQueues, type StreamConnectionPullJobData } from "../../lib/queue"
import type { FeatureFlagService } from "../feature-flags"
import { connectionNotFound } from "./errors"
import { enqueueProfileRefreshes, linkedRemoteWorkspaceId } from "./profiles"
import { StreamConnectionRepository, type ConnectionRef } from "./repository"

const PULL_COALESCE_MS = 1_000

interface Dependencies {
  pool: Pool
  featureFlagService: FeatureFlagService
}

export class StreamConnectionImportService {
  private readonly pool: Pool
  private readonly featureFlagService: FeatureFlagService

  constructor(deps: Dependencies) {
    this.pool = deps.pool
    this.featureFlagService = deps.featureFlagService
  }

  async requestPull(params: { workspaceId: string; connectionId: string; callerWorkspaceId: string }): Promise<void> {
    const flag = await this.featureFlagService.getWorkspaceFlag(params.workspaceId, "streamConnections")
    if (flag !== "on") throw connectionNotFound()
    const connection = await StreamConnectionRepository.findById(this.pool, params.workspaceId, params.connectionId)
    const pullable =
      connection?.role === "partner" &&
      connection.state === StreamConnectionStates.ACTIVE &&
      connection.remoteWorkspaceId === params.callerWorkspaceId
    if (!pullable) throw connectionNotFound()
    await enqueuePulls(this.pool, [{ workspaceId: params.workspaceId, connectionId: params.connectionId }])
  }

  async requestProfileRefresh(params: {
    workspaceId: string
    connectionId: string
    callerWorkspaceId: string
  }): Promise<void> {
    const flag = await this.featureFlagService.getWorkspaceFlag(params.workspaceId, "streamConnections")
    if (flag !== "on") throw connectionNotFound()
    const connection = await StreamConnectionRepository.findById(this.pool, params.workspaceId, params.connectionId)
    if (linkedRemoteWorkspaceId(connection) !== params.callerWorkspaceId) throw connectionNotFound()
    await enqueueProfileRefreshes(this.pool, [{ workspaceId: params.workspaceId, connectionId: params.connectionId }])
  }

  async enqueueAllPulls(): Promise<void> {
    await enqueuePulls(this.pool, await StreamConnectionRepository.listActivePartnerConnections(this.pool))
  }

  async enqueueAllProfileRefreshes(): Promise<void> {
    await enqueueProfileRefreshes(this.pool, await StreamConnectionRepository.listActiveLinkedConnections(this.pool))
  }
}

export async function enqueuePulls(db: Querier, connections: ConnectionRef[]): Promise<void> {
  const now = Date.now()
  const window = Math.floor(now / PULL_COALESCE_MS)
  const processAfter = new Date((window + 1) * PULL_COALESCE_MS)
  await QueueRepository.batchInsert(
    db,
    connections.map(({ workspaceId, connectionId }) => {
      const payload: StreamConnectionPullJobData = { workspaceId, connectionId }
      return {
        id: `scpull_${workspaceId}_${connectionId}_${window}`,
        queueName: JobQueues.STREAM_CONNECTION_PULL,
        workspaceId,
        payload,
        processAfter,
        insertedAt: new Date(now),
      }
    })
  )
}
