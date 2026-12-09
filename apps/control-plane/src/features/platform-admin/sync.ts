import type { Pool } from "pg"
import { logger, OutboxRepository, type Querier } from "@threahq/backend-common"
import { PlatformRoleRepository } from "../backoffice"
import { WorkspaceRegistryRepository } from "../workspaces"
import type { RegionalClient } from "../../lib/regional-client"

export const OUTBOX_PLATFORM_ADMIN_SYNC = "platform_admin_sync"

export interface PlatformAdminSyncPayload extends Record<string, unknown> {
  workosUserId: string
}

interface Dependencies {
  pool: Pool
  regionalClient: RegionalClient
}

export class PlatformAdminSyncService {
  private pool: Pool
  private regionalClient: RegionalClient

  constructor({ pool, regionalClient }: Dependencies) {
    this.pool = pool
    this.regionalClient = regionalClient
  }

  async enqueueMany(db: Querier, workosUserIds: string[]): Promise<void> {
    await OutboxRepository.insertMany(
      db,
      workosUserIds.map((workosUserId) => ({
        eventType: OUTBOX_PLATFORM_ADMIN_SYNC,
        payload: { workosUserId } satisfies PlatformAdminSyncPayload,
      }))
    )
  }

  async enqueueIfAdmin(db: Querier, workosUserId: string): Promise<void> {
    const row = await PlatformRoleRepository.findByWorkosUserId(db, workosUserId)
    if (row?.role === "admin") {
      await OutboxRepository.insert(db, OUTBOX_PLATFORM_ADMIN_SYNC, {
        workosUserId,
      } satisfies PlatformAdminSyncPayload)
    }
  }

  async syncToRegions(payload: PlatformAdminSyncPayload): Promise<void> {
    const role = await PlatformRoleRepository.findByWorkosUserId(this.pool, payload.workosUserId)
    const isPlatformAdmin = role?.role === "admin"
    const workspaces = await WorkspaceRegistryRepository.listByUser(this.pool, payload.workosUserId)
    if (workspaces.length === 0) return

    const results = await Promise.allSettled(
      workspaces.map((ws) =>
        this.regionalClient.syncPlatformAdminAccess(ws.region, {
          workspaceId: ws.id,
          workosUserId: payload.workosUserId,
          isPlatformAdmin,
        })
      )
    )

    const errors: unknown[] = []
    results.forEach((result, idx) => {
      if (result.status === "rejected") {
        const ws = workspaces[idx]
        logger.error(
          { err: result.reason, region: ws.region, workspaceId: ws.id, workosUserId: payload.workosUserId },
          "Regional platform-admin sync failed for workspace"
        )
        errors.push(result.reason)
      }
    })

    if (errors.length > 0) {
      throw new AggregateError(errors, "Regional platform-admin sync failed for one or more workspaces")
    }
  }
}
