import type { Pool } from "pg"
import { logger, type WorkosMembershipStatus } from "@threahq/backend-common"
import { WorkspaceRegistryRepository } from "../workspaces"
import type { RegionalClient } from "../../lib/regional-client"

export const OUTBOX_AUTHZ_MEMBERSHIP_CHANGED = "authz_membership_changed"
export const OUTBOX_AUTHZ_MEMBERSHIP_REMOVED = "authz_membership_removed"

export interface AuthzMembershipChangedPayload extends Record<string, unknown> {
  workosOrganizationId: string
  workosUserId: string
  roleSlugs: string[]
  status: WorkosMembershipStatus
  lastEventAt: string
}

export interface AuthzMembershipRemovedPayload extends Record<string, unknown> {
  workosOrganizationId: string
  workosUserId: string
  eventCreatedAt: string
}

interface Dependencies {
  pool: Pool
  regionalClient: RegionalClient
  workspaceLookupTtlMs?: number
}

type WorkspaceRow = { id: string; region: string }

interface CachedLookup {
  expiresAt: number
  rows: WorkspaceRow[]
}

function parseIsoTimestamp(value: string, fieldName: string): Date {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ${fieldName}: ${value}`)
  }
  return parsed
}

export class RegionalAuthzFanOut {
  private pool: Pool
  private regionalClient: RegionalClient
  private readonly workspaceLookupTtlMs: number
  private readonly workspaceLookupCache = new Map<string, CachedLookup>()

  constructor({ pool, regionalClient, workspaceLookupTtlMs = 1_000 }: Dependencies) {
    this.pool = pool
    this.regionalClient = regionalClient
    this.workspaceLookupTtlMs = workspaceLookupTtlMs
  }

  async handleMembershipChanged(payload: AuthzMembershipChangedPayload): Promise<void> {
    const lastEventAt = parseIsoTimestamp(payload.lastEventAt, "lastEventAt")
    await this.dispatchToWorkspaces(payload.workosOrganizationId, "fan-out", async (ws) =>
      this.regionalClient.syncWorkspaceMembership(ws.region, {
        workspaceId: ws.id,
        workosUserId: payload.workosUserId,
        roleSlugs: payload.roleSlugs,
        status: payload.status,
        lastEventAt,
      })
    )
  }

  async handleMembershipRemoved(payload: AuthzMembershipRemovedPayload): Promise<void> {
    const eventCreatedAt = parseIsoTimestamp(payload.eventCreatedAt, "eventCreatedAt")
    await this.dispatchToWorkspaces(payload.workosOrganizationId, "removal fan-out", async (ws) =>
      this.regionalClient.removeWorkspaceMembership(ws.region, {
        workspaceId: ws.id,
        workosUserId: payload.workosUserId,
        eventCreatedAt,
      })
    )
  }

  private async dispatchToWorkspaces(
    workosOrganizationId: string,
    op: string,
    send: (ws: WorkspaceRow) => Promise<void>
  ): Promise<void> {
    const workspaces = await this.lookupWorkspaces(workosOrganizationId)
    if (workspaces.length === 0) return

    const results = await Promise.allSettled(workspaces.map((ws) => send(ws)))

    const errors: unknown[] = []
    results.forEach((result, idx) => {
      if (result.status === "rejected") {
        const ws = workspaces[idx]
        logger.error(
          { err: result.reason, region: ws.region, workspaceId: ws.id, workosOrganizationId },
          `Regional authz ${op} failed for workspace`
        )
        errors.push(result.reason)
      }
    })

    if (errors.length > 0) {
      throw new AggregateError(errors, `Regional authz ${op} failed for one or more workspaces`)
    }
  }

  private async lookupWorkspaces(workosOrganizationId: string): Promise<WorkspaceRow[]> {
    const now = Date.now()
    const cached = this.workspaceLookupCache.get(workosOrganizationId)
    if (cached && cached.expiresAt > now) {
      return cached.rows
    }
    for (const [orgId, entry] of this.workspaceLookupCache) {
      if (entry.expiresAt <= now) this.workspaceLookupCache.delete(orgId)
    }
    const rows = await WorkspaceRegistryRepository.listByWorkosOrganizationId(this.pool, workosOrganizationId)
    this.workspaceLookupCache.set(workosOrganizationId, {
      rows,
      expiresAt: now + this.workspaceLookupTtlMs,
    })
    return rows
  }
}
