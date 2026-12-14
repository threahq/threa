import type { Pool } from "pg"
import {
  logger,
  OutboxRepository,
  withTransaction,
  WORKOS_MEMBERSHIP_STATUSES,
  type WorkosOrgService,
} from "@threahq/backend-common"
import { WorkspaceRegistryRepository } from "../workspaces"
import { WorkosAuthzRepository } from "./repository"
import {
  OUTBOX_AUTHZ_MEMBERSHIP_CHANGED,
  OUTBOX_AUTHZ_MEMBERSHIP_REMOVED,
  type AuthzMembershipChangedPayload,
  type AuthzMembershipRemovedPayload,
} from "./fan-out"
import type { WorkosEventPollerLock } from "../../lib/workos-event-poller-lock"

interface Dependencies {
  pool: Pool
  workosOrgService: WorkosOrgService
  lock?: WorkosEventPollerLock
}

export interface WorkosAuthzBackfillResult {
  orgsScanned: number
  membershipsUpserted: number
  membershipsRemoved: number
}

export interface WorkosAuthzOrganizationBackfillResult {
  membershipsUpserted: number
  membershipsRemoved: number
  outboxEventIds: string[]
}

export class WorkosAuthzBackfill {
  private pool: Pool
  private workosOrgService: WorkosOrgService
  private lock?: WorkosEventPollerLock

  constructor({ pool, workosOrgService, lock }: Dependencies) {
    this.pool = pool
    this.workosOrgService = workosOrgService
    this.lock = lock
  }

  async run(): Promise<WorkosAuthzBackfillResult> {
    const orgIds = await WorkspaceRegistryRepository.listWorkosOrganizationIds(this.pool)

    let membershipsUpserted = 0
    let membershipsRemoved = 0
    let hadErrors = false
    for (const orgId of orgIds) {
      try {
        const result = await this.runForOrganizationInternal(orgId)
        membershipsUpserted += result.membershipsUpserted
        membershipsRemoved += result.membershipsRemoved
      } catch (err) {
        hadErrors = true
        logger.error({ err, organizationId: orgId }, "Failed to backfill WorkOS memberships for organization")
      }
    }

    if (!hadErrors && this.lock) {
      await this.lock.stampBackfill()
    }

    logger.info(
      { orgsScanned: orgIds.length, membershipsUpserted, membershipsRemoved, hadErrors },
      "WorkOS authz backfill complete"
    )
    return { orgsScanned: orgIds.length, membershipsUpserted, membershipsRemoved }
  }

  async runForOrganization(workosOrganizationId: string): Promise<WorkosAuthzOrganizationBackfillResult> {
    const result = await this.runForOrganizationInternal(workosOrganizationId)
    logger.info(
      {
        organizationId: workosOrganizationId,
        membershipsUpserted: result.membershipsUpserted,
        membershipsRemoved: result.membershipsRemoved,
        outboxEventCount: result.outboxEventIds.length,
      },
      "WorkOS authz per-organization backfill complete"
    )
    return result
  }

  private async runForOrganizationInternal(orgId: string): Promise<WorkosAuthzOrganizationBackfillResult> {
    const observedAt = new Date()
    const memberships = await this.workosOrgService.listOrganizationMemberships(orgId, [...WORKOS_MEMBERSHIP_STATUSES])
    const { reconciled, outboxEventIds } = await withTransaction(this.pool, async (client) => {
      for (const m of memberships) {
        await WorkosAuthzRepository.upsertMembershipFromBackfill(client, {
          organizationMembershipId: m.id,
          workosOrganizationId: m.organizationId,
          workosUserId: m.userId,
          status: m.status,
          roleSlugs: m.roleSlugs,
          observedAt,
        })
      }
      const removedRows = await WorkosAuthzRepository.reconcileOrganizationSnapshotReturning(client, {
        workosOrganizationId: orgId,
        snapshotMembershipIds: memberships.map((m) => m.id),
        observedAt,
      })

      const observedAtIso = observedAt.toISOString()
      type AuthzOutboxEntry =
        | { eventType: typeof OUTBOX_AUTHZ_MEMBERSHIP_CHANGED; payload: AuthzMembershipChangedPayload }
        | { eventType: typeof OUTBOX_AUTHZ_MEMBERSHIP_REMOVED; payload: AuthzMembershipRemovedPayload }
      const outboxEntries: AuthzOutboxEntry[] = [
        ...memberships.map(
          (m): AuthzOutboxEntry => ({
            eventType: OUTBOX_AUTHZ_MEMBERSHIP_CHANGED,
            payload: {
              workosOrganizationId: m.organizationId,
              workosUserId: m.userId,
              roleSlugs: m.roleSlugs,
              status: m.status,
              lastEventAt: observedAtIso,
            },
          })
        ),
        ...removedRows.map(
          (removed): AuthzOutboxEntry => ({
            eventType: OUTBOX_AUTHZ_MEMBERSHIP_REMOVED,
            payload: {
              workosOrganizationId: removed.workos_organization_id,
              workosUserId: removed.workos_user_id,
              eventCreatedAt: observedAtIso,
            },
          })
        ),
      ]
      const inserted = await OutboxRepository.insertMany(client, outboxEntries)
      return {
        reconciled: removedRows.length,
        outboxEventIds: inserted.map((e) => e.id.toString()),
      }
    })
    return {
      membershipsUpserted: memberships.length,
      membershipsRemoved: reconciled,
      outboxEventIds,
    }
  }
}
