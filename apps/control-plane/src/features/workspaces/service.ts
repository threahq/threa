import type { Pool, PoolClient } from "pg"
import {
  HttpError,
  isUniqueViolation,
  workspaceId as generateWorkspaceId,
  generateUniqueSlug,
  withTransaction,
  logger,
  displayNameFromWorkos,
  OutboxRepository,
  validateRequest,
  type WorkosOrgService,
} from "@threahq/backend-common"
import {
  WORKSPACE_ROLE_SLUGS,
  WORKSPACE_TIERS,
  orgWorkspaceEnsureSchema,
  type OrgWorkspaceClaimRequest,
  type OrgWorkspaceEnsureRequest,
  type OrgWorkspacePerson,
  type WorkspaceTier,
} from "@threahq/types"
import { z } from "zod"
import { WorkspaceRegistryRepository } from "./repository"
import { resyncWorkspaceConnections } from "../stream-connections"
import { invalidRequest } from "../../lib/validation"
import type { WorkosOrganizationProvisioner } from "./workos-organization"
import type { RegionalClient } from "../../lib/regional-client"
import type { KvClient } from "../../lib/cloudflare-kv-client"
import type { PlatformAdminSyncService } from "../platform-admin"

export const OUTBOX_KV_SYNC = "kv_sync"
export const OUTBOX_REGIONAL_CREATE = "regional_create"
export const OUTBOX_WORKSPACE_TIER_SYNC = "workspace_tier_sync"
export const OUTBOX_ORG_WORKSPACE_ENSURE = "org_workspace_ensure"
export const OUTBOX_ORG_WORKSPACE_CLAIM = "org_workspace_claim"

const orgWorkspaceInputSchema = orgWorkspaceEnsureSchema.pick({ name: true, people: true })

const orgKeySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("email_domain"), domain: z.string().trim().toLowerCase().min(1) }),
  z.object({
    kind: z.literal("external_team"),
    provider: z.string().regex(/^[^:]+$/),
    externalTeamId: z.string().min(1),
  }),
])
export type OrgKey = z.input<typeof orgKeySchema>

function serializeOrgKey(key: z.output<typeof orgKeySchema>): string {
  switch (key.kind) {
    case "email_domain":
      return `email_domain:${key.domain}`
    case "external_team":
      return `external_team:${key.provider}:${key.externalTeamId}`
  }
}

interface Dependencies {
  pool: Pool
  regionalClient: RegionalClient
  workosOrgService: WorkosOrgService
  workosOrganizationProvisioner: WorkosOrganizationProvisioner
  kvClient: KvClient
  platformAdminSync: PlatformAdminSyncService
  availableRegions: string[]
  requireWorkspaceCreationInvite: boolean
}

export class ControlPlaneWorkspaceService {
  private pool: Pool
  private regionalClient: RegionalClient
  private workosOrgService: WorkosOrgService
  private workosOrganizationProvisioner: WorkosOrganizationProvisioner
  private kvClient: KvClient
  private platformAdminSync: PlatformAdminSyncService
  private availableRegions: Set<string>
  private requireInvite: boolean

  constructor(deps: Dependencies) {
    this.pool = deps.pool
    this.regionalClient = deps.regionalClient
    this.workosOrgService = deps.workosOrgService
    this.workosOrganizationProvisioner = deps.workosOrganizationProvisioner
    this.kvClient = deps.kvClient
    this.platformAdminSync = deps.platformAdminSync
    this.availableRegions = new Set(deps.availableRegions)
    this.requireInvite = deps.requireWorkspaceCreationInvite
  }

  private defaultRegion(): string {
    const first = this.availableRegions.values().next().value
    if (!first) {
      throw new HttpError("No regions available", { status: 500, code: "NO_REGIONS" })
    }
    return first
  }

  private assertRegion(region: string): void {
    if (!this.availableRegions.has(region)) {
      throw new HttpError(`Invalid region: ${region}`, { status: 400, code: "INVALID_REGION" })
    }
  }

  private async withFreshSlug<T>(name: string, work: (client: PoolClient, slug: string) => Promise<T>): Promise<T> {
    const MAX_SLUG_ATTEMPTS = 3
    for (let attempt = 1; ; attempt++) {
      try {
        return await withTransaction(this.pool, async (client) => {
          const slug = await generateUniqueSlug(name, (s) => WorkspaceRegistryRepository.slugExists(client, s))
          return work(client, slug)
        })
      } catch (error) {
        if (attempt >= MAX_SLUG_ATTEMPTS || !isUniqueViolation(error, "workspace_registry_slug_key")) {
          throw error
        }
      }
    }
  }

  listRegions(): string[] {
    return [...this.availableRegions]
  }

  async getRegion(workspaceId: string): Promise<string | null> {
    return WorkspaceRegistryRepository.getRegion(this.pool, workspaceId)
  }

  async isMember(workspaceId: string, workosUserId: string): Promise<boolean> {
    return WorkspaceRegistryRepository.isMember(this.pool, workspaceId, workosUserId)
  }

  async listForUser(workosUserId: string) {
    const rows = await WorkspaceRegistryRepository.listByUser(this.pool, workosUserId)
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      region: row.region,
      tier: row.tier,
      iconKey: row.icon_key,
      createdBy: row.created_by_workos_user_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  async canCreate(email: string): Promise<boolean> {
    if (!this.requireInvite) return true
    return this.workosOrgService.hasAcceptedWorkspaceCreationInvitation(email)
  }

  async create(params: {
    name: string
    region?: string
    timezone?: string
    workosUserId: string
    authUser: { email: string; firstName?: string | null; lastName?: string | null }
  }) {
    const { name, workosUserId, authUser } = params
    const email = authUser.email
    const displayName = displayNameFromWorkos(authUser)

    const region = params.region ?? this.defaultRegion()
    this.assertRegion(region)

    if (!(await this.canCreate(email))) {
      throw new HttpError("Workspace creation requires an accepted invitation", {
        status: 403,
        code: "INVITATION_REQUIRED",
      })
    }

    const id = generateWorkspaceId()

    const workspace = await this.withFreshSlug(name, async (client, slug) => {
      const ws = await WorkspaceRegistryRepository.insert(client, {
        id,
        name,
        slug,
        region,
        createdByWorkosUserId: workosUserId,
      })
      await WorkspaceRegistryRepository.insertMembership(client, id, workosUserId)

      await OutboxRepository.insert(client, OUTBOX_REGIONAL_CREATE, {
        workspaceId: id,
        name,
        slug,
        region,
        ownerWorkosUserId: workosUserId,
        ownerEmail: email,
        ownerName: displayName,
        timezone: params.timezone,
      })
      await OutboxRepository.insert(client, OUTBOX_KV_SYNC, { workspaceId: id, region })

      await this.platformAdminSync.enqueueIfAdmin(client, workosUserId)

      return ws
    })

    const result = {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      region: workspace.region,
      tier: workspace.tier,
      iconKey: workspace.icon_key,
      createdBy: workspace.created_by_workos_user_id,
      createdAt: workspace.created_at,
      updatedAt: workspace.updated_at,
    }

    try {
      const orgId = await this.workosOrganizationProvisioner.ensureWorkosOrganization(id)
      if (orgId) {
        await this.workosOrgService.ensureOrganizationMembership({
          organizationId: orgId,
          userId: workosUserId,
          roleSlug: WORKSPACE_ROLE_SLUGS.OWNER,
        })
      }
    } catch (error) {
      logger.warn({ err: error, workspaceId: id }, "Failed to sync WorkOS org membership on workspace creation")
    }

    return result
  }

  async ensureOrgWorkspace(params: {
    orgKey: OrgKey
    name: string
    region: string
    people: OrgWorkspacePerson[]
  }): Promise<{ workspaceId: string; created: boolean }> {
    const { name, people } = validateRequest(
      orgWorkspaceInputSchema,
      { name: params.name, people: params.people },
      invalidRequest
    )
    this.assertRegion(params.region)
    const orgKey = serializeOrgKey(validateRequest(orgKeySchema, params.orgKey, invalidRequest))
    const id = generateWorkspaceId()

    return this.withFreshSlug(name, async (client, slug) => {
      const created = await WorkspaceRegistryRepository.insertForOrgIfAbsent(client, {
        id,
        name,
        slug,
        region: params.region,
        tier: WORKSPACE_TIERS.CONNECT,
        orgKey,
      })
      const workspace = await WorkspaceRegistryRepository.findByOrgKey(client, orgKey)
      if (!workspace) throw new Error(`Org workspace row missing after insert for ${orgKey}`)

      await OutboxRepository.insert(client, OUTBOX_ORG_WORKSPACE_ENSURE, {
        workspaceId: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        tier: workspace.tier,
        region: workspace.region,
        people,
      } satisfies OrgWorkspaceEnsurePayload)
      if (created) {
        await OutboxRepository.insert(client, OUTBOX_KV_SYNC, {
          workspaceId: workspace.id,
          region: workspace.region,
        } satisfies KvSyncPayload)
      }

      return { workspaceId: workspace.id, created }
    })
  }

  async claimOrgWorkspaces(params: {
    workosUserId: string
    email: string
    emailVerified: boolean
    name: string
  }): Promise<void> {
    const { workosUserId, email, emailVerified, name } = params
    const domain = email
      .slice(email.lastIndexOf("@") + 1)
      .trim()
      .toLowerCase()
    if (!emailVerified || !email.includes("@") || !domain) return
    const orgKey = serializeOrgKey({ kind: "email_domain", domain })

    const claim = await withTransaction(this.pool, async (client) => {
      const workspace = await WorkspaceRegistryRepository.findByOrgKey(client, orgKey)
      if (!workspace) return null
      if (!(await WorkspaceRegistryRepository.insertMembership(client, workspace.id, workosUserId))) {
        const role =
          workspace.created_by_workos_user_id === workosUserId
            ? WORKSPACE_ROLE_SLUGS.OWNER
            : WORKSPACE_ROLE_SLUGS.MEMBER
        return { workspaceId: workspace.id, role }
      }

      const role = (await WorkspaceRegistryRepository.claimCreatorIfUnset(client, workspace.id, workosUserId))
        ? WORKSPACE_ROLE_SLUGS.OWNER
        : WORKSPACE_ROLE_SLUGS.MEMBER
      await OutboxRepository.insert(client, OUTBOX_ORG_WORKSPACE_CLAIM, {
        workspaceId: workspace.id,
        region: workspace.region,
        workosUserId,
        email: email.toLowerCase(),
        name,
        role,
      } satisfies OrgWorkspaceClaimPayload)
      return { workspaceId: workspace.id, role }
    })
    if (!claim) return

    try {
      const orgId = await this.workosOrganizationProvisioner.ensureWorkosOrganization(claim.workspaceId)
      if (orgId) {
        await this.workosOrgService.ensureOrganizationMembership({
          organizationId: orgId,
          userId: workosUserId,
          roleSlug: claim.role,
        })
      }
    } catch (error) {
      logger.warn(
        { err: error, workspaceId: claim.workspaceId },
        "Failed to sync WorkOS org membership on org workspace claim"
      )
    }
  }

  async claimOrgWorkspaceInRegion(payload: OrgWorkspaceClaimPayload): Promise<void> {
    const { region, ...request } = payload
    await this.regionalClient.claimOrgWorkspace(region, request)
  }

  async ensureOrgWorkspaceInRegion(payload: OrgWorkspaceEnsurePayload): Promise<void> {
    const { region, ...request } = payload
    await this.regionalClient.ensureOrgWorkspace(region, request)
  }

  async provisionRegional(payload: RegionalCreatePayload): Promise<void> {
    await this.regionalClient.createWorkspace(payload.region, {
      id: payload.workspaceId,
      name: payload.name,
      slug: payload.slug,
      ownerWorkosUserId: payload.ownerWorkosUserId,
      ownerEmail: payload.ownerEmail,
      ownerName: payload.ownerName,
      timezone: payload.timezone,
    })
    logger.info({ workspaceId: payload.workspaceId, region: payload.region }, "Workspace provisioned in region")
  }

  async syncIdentity(workspaceId: string, identity: { name: string; iconKey: string | null }): Promise<void> {
    const updated = await withTransaction(this.pool, async (client) => {
      const result = await WorkspaceRegistryRepository.updateIdentity(client, workspaceId, identity)
      if (result?.changed) await resyncWorkspaceConnections(client, workspaceId)
      return result
    })
    if (!updated) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }
    if (updated.workosOrganizationId) {
      await this.workosOrgService.renameOrganization({
        organizationId: updated.workosOrganizationId,
        name: identity.name,
      })
    }
  }

  async setTier(workspaceId: string, tier: WorkspaceTier): Promise<WorkspaceTier> {
    await withTransaction(this.pool, async (client) => {
      if (!(await WorkspaceRegistryRepository.updateTier(client, workspaceId, tier))) {
        throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
      }
      await OutboxRepository.insert(client, OUTBOX_WORKSPACE_TIER_SYNC, {
        workspaceId,
      } satisfies WorkspaceTierSyncPayload)
    })
    return tier
  }

  async syncTierToRegion(payload: WorkspaceTierSyncPayload): Promise<void> {
    const workspace = await WorkspaceRegistryRepository.findById(this.pool, payload.workspaceId)
    if (!workspace) {
      logger.warn({ workspaceId: payload.workspaceId }, "Workspace tier sync skipped: workspace not in registry")
      return
    }
    await this.regionalClient.syncWorkspaceTier(workspace.region, { workspaceId: workspace.id, tier: workspace.tier })
  }

  async syncToKv(payload: KvSyncPayload): Promise<void> {
    await this.kvClient.putWorkspaceRegion(payload.workspaceId, payload.region)
  }
}

export interface KvSyncPayload {
  workspaceId: string
  region: string
}

export interface WorkspaceTierSyncPayload extends Record<string, unknown> {
  workspaceId: string
}

export interface RegionalCreatePayload {
  workspaceId: string
  name: string
  slug: string
  region: string
  ownerWorkosUserId: string
  ownerEmail: string
  ownerName: string
  timezone?: string
}

export interface OrgWorkspaceEnsurePayload extends OrgWorkspaceEnsureRequest {
  region: string
}

export interface OrgWorkspaceClaimPayload extends OrgWorkspaceClaimRequest {
  region: string
}
