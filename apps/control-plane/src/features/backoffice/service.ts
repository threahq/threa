import type { Pool } from "pg"
import {
  HttpError,
  logger,
  OutboxRepository,
  getWorkosErrorCode,
  displayNameFromWorkos,
  type OutboxEventStatus,
  type WorkosOrgService,
  type WorkosUserSummary,
} from "@threahq/backend-common"
import type { InvitationStatus, WorkspaceInvitableRole, WorkspaceTier } from "@threahq/types"
import { PlatformRoleRepository } from "./repository"
import { WorkspaceRegistryRepository } from "../workspaces"
import { WorkosAuthzBackfill, WorkosAuthzRepository } from "../workos-authz"
import type { WorkosAuthzOrganizationBackfillResult } from "../workos-authz"
import { InvitationShadowRepository } from "../invitation-shadows"
import { WaitlistRepository } from "../waitlist"
import { CONTROL_PLANE_LISTENER_ID } from "../../lib/outbox-listeners"

const WAITLIST_LIST_LIMIT = 500

export const PLATFORM_ROLES = ["admin"] as const
export type PlatformRole = (typeof PLATFORM_ROLES)[number]

export function isValidPlatformRole(value: string): value is PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(value)
}

const WORKOS_ERROR_CODES = {
  EMAIL_ALREADY_INVITED: "email_already_invited_to_organization",
  USER_ALREADY_MEMBER: "user_already_organization_member",
  USER_ALREADY_EXISTS: "user_already_exists",
} as const

const USER_ALREADY_EXISTS_MESSAGE = "User already exists"

function isUserAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  if ("message" in error && typeof error.message === "string") {
    return error.message.includes(USER_ALREADY_EXISTS_MESSAGE)
  }
  return false
}

export interface WorkspaceRef {
  id: string
  name: string
  slug: string
}

export interface WorkspaceOwnerInvitation {
  id: string
  email: string
  state: InvitationStatus
  acceptedAt: string | null
  revokedAt: string | null
  expiresAt: string
  createdAt: string
  updatedAt: string
  workspaces: WorkspaceRef[]
}

export interface WorkspaceSummary {
  id: string
  name: string
  slug: string
  region: string
  tier: WorkspaceTier
  createdByWorkosUserId: string | null
  workosOrganizationId: string | null
  iconKey: string | null
  memberCount: number
  createdAt: string
  updatedAt: string
}

export interface WorkspaceOwnerSummary {
  workosUserId: string
  email: string | null
  name: string | null
}

export interface WorkspaceDetail extends WorkspaceSummary {
  owner: WorkspaceOwnerSummary | null
}

export interface WorkspaceMemberSummary {
  workosUserId: string
  email: string | null
  firstName: string | null
  lastName: string | null
  status: string
  roleSlugs: string[]
  lastEventAt: string
}

export interface WorkspaceInvitationSummary {
  id: string
  kind: "email" | "link"
  email: string | null
  roleSlug: WorkspaceInvitableRole
  expiresAt: string | null
  createdAt: string
  inviter: {
    workosUserId: string
    email: string | null
    name: string | null
  } | null
}

export interface WaitlistEntry {
  id: string
  email: string
  source: string | null
  status: string
  createdAt: string
}

export interface WaitlistStats {
  total: number
  pending: number
  invited: number
}

export interface WaitlistOverview {
  entries: WaitlistEntry[]
  stats: WaitlistStats
  truncated: boolean
}

export interface BackofficeConfig {
  workspaceAppBaseUrl: string
  workosEnvironmentId: string | null
}

interface Dependencies {
  pool: Pool
  workosOrgService: WorkosOrgService
  authzBackfill: WorkosAuthzBackfill
  workspaceAppBaseUrl: string
  workosEnvironmentId: string | null
}

export class BackofficeService {
  private pool: Pool
  private workosOrgService: WorkosOrgService
  private authzBackfill: WorkosAuthzBackfill
  private workspaceAppBaseUrl: string
  private workosEnvironmentId: string | null

  constructor({ pool, workosOrgService, authzBackfill, workspaceAppBaseUrl, workosEnvironmentId }: Dependencies) {
    this.pool = pool
    this.workosOrgService = workosOrgService
    this.authzBackfill = authzBackfill
    this.workspaceAppBaseUrl = workspaceAppBaseUrl
    this.workosEnvironmentId = workosEnvironmentId
  }

  getConfig(): BackofficeConfig {
    return {
      workspaceAppBaseUrl: this.workspaceAppBaseUrl,
      workosEnvironmentId: this.workosEnvironmentId,
    }
  }

  async isPlatformAdmin(workosUserId: string): Promise<boolean> {
    const row = await PlatformRoleRepository.findByWorkosUserId(this.pool, workosUserId)
    return row?.role === "admin"
  }

  async createWorkspaceOwnerInvitation(params: {
    email: string
    inviterWorkosUserId: string
  }): Promise<WorkspaceOwnerInvitation> {
    try {
      const invitation = await this.workosOrgService.sendInvitation({
        email: params.email,
        inviterUserId: params.inviterWorkosUserId,
      })
      logger.info(
        { email: params.email, invitationId: invitation.id, inviter: params.inviterWorkosUserId },
        "Backoffice: workspace owner invitation sent"
      )
      const now = new Date().toISOString()
      return {
        id: invitation.id,
        email: params.email,
        state: "pending",
        acceptedAt: null,
        revokedAt: null,
        expiresAt: invitation.expiresAt.toISOString(),
        createdAt: now,
        updatedAt: now,
        workspaces: [],
      }
    } catch (error) {
      this.rethrowWorkosInvitationError(error)
    }
  }

  async revokeWorkspaceOwnerInvitation(invitationId: string): Promise<void> {
    await this.workosOrgService.revokeInvitation(invitationId)
    logger.info({ invitationId }, "Backoffice: workspace owner invitation revoked")
  }

  async resendWorkspaceOwnerInvitation(invitationId: string): Promise<WorkspaceOwnerInvitation> {
    try {
      const fresh = await this.workosOrgService.resendInvitation(invitationId)
      logger.info({ oldInvitationId: invitationId, newInvitationId: fresh.id }, "Backoffice: invitation resent")
      const all = await this.workosOrgService.listAppInvitations()
      const match = all.find((i) => i.id === fresh.id)
      if (!match) {
        throw new HttpError("Resent invitation not found", { status: 500, code: "RESEND_FAILED" })
      }
      return {
        id: match.id,
        email: match.email,
        state: match.state,
        acceptedAt: match.acceptedAt,
        revokedAt: match.revokedAt,
        expiresAt: match.expiresAt,
        createdAt: match.createdAt,
        updatedAt: match.updatedAt,
        workspaces: [],
      }
    } catch (error) {
      this.rethrowWorkosInvitationError(error)
    }
  }

  async listWorkspaceOwnerInvitations(): Promise<WorkspaceOwnerInvitation[]> {
    const raw = await this.workosOrgService.listAppInvitations()
    const acceptedUserIds = raw.map((i) => i.acceptedUserId).filter((id): id is string => id != null)

    const workspacesByUser =
      acceptedUserIds.length > 0
        ? await this.buildWorkspaceRefsByUser(acceptedUserIds)
        : new Map<string, WorkspaceRef[]>()

    return raw.map((invite) => ({
      id: invite.id,
      email: invite.email,
      state: invite.state,
      acceptedAt: invite.acceptedAt,
      revokedAt: invite.revokedAt,
      expiresAt: invite.expiresAt,
      createdAt: invite.createdAt,
      updatedAt: invite.updatedAt,
      workspaces: invite.acceptedUserId ? (workspacesByUser.get(invite.acceptedUserId) ?? []) : [],
    }))
  }

  async listAllWorkspaces(): Promise<WorkspaceSummary[]> {
    const rows = await WorkspaceRegistryRepository.listAllWithMemberCounts(this.pool)
    return rows.map((row) => this.toWorkspaceSummary(row))
  }

  async getWorkspaceDetail(id: string): Promise<WorkspaceDetail> {
    const row = await WorkspaceRegistryRepository.findByIdWithMemberCount(this.pool, id)
    if (!row) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }
    const ownerId = row.created_by_workos_user_id
    return {
      ...this.toWorkspaceSummary(row),
      owner: ownerId ? summarizeOwner(ownerId, await this.workosOrgService.getUser(ownerId)) : null,
    }
  }

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberSummary[]> {
    const workspace = await WorkspaceRegistryRepository.findById(this.pool, workspaceId)
    if (!workspace) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }
    if (!workspace.workos_organization_id) {
      return []
    }

    const rows = await WorkosAuthzRepository.listByOrganization(this.pool, workspace.workos_organization_id)
    if (rows.length === 0) return []

    const userByWorkosId = new Map<string, WorkosUserSummary>()
    try {
      const users = await this.workosOrgService.listOrganizationUsers(workspace.workos_organization_id)
      for (const user of users) userByWorkosId.set(user.id, user)
    } catch (err) {
      logger.warn(
        { err, workspaceId, organizationId: workspace.workos_organization_id },
        "Backoffice: failed to list WorkOS users for organization; rendering members without enrichment"
      )
    }

    return rows.map((row) => {
      const user = userByWorkosId.get(row.workos_user_id) ?? null
      return {
        workosUserId: row.workos_user_id,
        email: user?.email ?? null,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        status: row.status,
        roleSlugs: row.role_slugs,
        lastEventAt: row.last_event_at.toISOString(),
      }
    })
  }

  async resyncWorkspaceMembers(workspaceId: string): Promise<WorkosAuthzOrganizationBackfillResult> {
    const workspace = await WorkspaceRegistryRepository.findById(this.pool, workspaceId)
    if (!workspace) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }
    if (!workspace.workos_organization_id) {
      throw new HttpError("Workspace not linked to a WorkOS organization", {
        status: 400,
        code: "NOT_LINKED",
      })
    }
    return this.authzBackfill.runForOrganization(workspace.workos_organization_id)
  }

  async getOutboxEventStatuses(eventIds: string[]): Promise<OutboxEventStatus[]> {
    if (eventIds.length === 0) return []
    const bigIntIds = eventIds.map((id) => {
      try {
        return BigInt(id)
      } catch {
        throw new HttpError("Invalid outbox event id", { status: 400, code: "VALIDATION_ERROR" })
      }
    })
    return OutboxRepository.getEventStatuses(this.pool, CONTROL_PLANE_LISTENER_ID, bigIntIds)
  }

  async listWorkspaceInvitations(workspaceId: string): Promise<WorkspaceInvitationSummary[]> {
    const workspace = await WorkspaceRegistryRepository.findById(this.pool, workspaceId)
    if (!workspace) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }

    const rows = await InvitationShadowRepository.listPendingByWorkspace(this.pool, workspaceId)
    if (rows.length === 0) return []

    const uniqueInviterIds = Array.from(
      new Set(rows.map((r) => r.inviter_workos_user_id).filter((id): id is string => id != null))
    )
    const inviterById = new Map<string, WorkosUserSummary>()
    if (uniqueInviterIds.length > 0) {
      const lookups = await Promise.all(
        uniqueInviterIds.map(async (id) => {
          try {
            return await this.workosOrgService.getUser(id)
          } catch (err) {
            logger.warn({ err, workosUserId: id, workspaceId }, "Backoffice: failed to resolve inviter user")
            return null
          }
        })
      )
      for (const user of lookups) {
        if (user) inviterById.set(user.id, user)
      }
    }

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind === "link" ? "link" : "email",
      email: row.email,
      roleSlug: row.role_slug,
      expiresAt: row.expires_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      inviter: summarizeInviter(row.inviter_workos_user_id, inviterById),
    }))
  }

  async listWaitlist(): Promise<WaitlistOverview> {
    const [rows, counts] = await Promise.all([
      WaitlistRepository.list(this.pool, WAITLIST_LIST_LIMIT),
      WaitlistRepository.statusCounts(this.pool),
    ])

    const countByStatus = new Map(counts.map((c) => [c.status, c.count]))
    const total = counts.reduce((sum, c) => sum + c.count, 0)

    return {
      entries: rows.map((row) => ({
        id: row.id,
        email: row.email,
        source: row.source,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      })),
      stats: {
        total,
        pending: countByStatus.get("pending") ?? 0,
        invited: countByStatus.get("invited") ?? 0,
      },
      truncated: total > rows.length,
    }
  }

  private rethrowWorkosInvitationError(error: unknown): never {
    const code = getWorkosErrorCode(error)
    if (code === WORKOS_ERROR_CODES.EMAIL_ALREADY_INVITED) {
      throw new HttpError("An invitation for this email already exists", {
        status: 409,
        code: "ALREADY_INVITED",
      })
    }
    if (code === WORKOS_ERROR_CODES.USER_ALREADY_MEMBER) {
      throw new HttpError("This user already has a Threa account", {
        status: 409,
        code: "ALREADY_MEMBER",
      })
    }
    if (code === WORKOS_ERROR_CODES.USER_ALREADY_EXISTS || isUserAlreadyExistsError(error)) {
      throw new HttpError("A Threa user with this email already exists", {
        status: 409,
        code: "USER_ALREADY_EXISTS",
      })
    }
    throw error
  }

  private toWorkspaceSummary(row: {
    id: string
    name: string
    slug: string
    region: string
    tier: WorkspaceTier
    created_by_workos_user_id: string | null
    workos_organization_id: string | null
    icon_key: string | null
    member_count: number
    created_at: Date
    updated_at: Date
  }): WorkspaceSummary {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      region: row.region,
      tier: row.tier,
      createdByWorkosUserId: row.created_by_workos_user_id,
      workosOrganizationId: row.workos_organization_id,
      iconKey: row.icon_key,
      memberCount: row.member_count,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }
  }

  private async buildWorkspaceRefsByUser(workosUserIds: string[]): Promise<Map<string, WorkspaceRef[]>> {
    const idsByUser = await WorkspaceRegistryRepository.listIdsByUser(this.pool, workosUserIds)
    const allWorkspaceIds = Array.from(new Set([...idsByUser.values()].flat()))
    if (allWorkspaceIds.length === 0) return new Map()

    const rows = await WorkspaceRegistryRepository.findByIds(this.pool, allWorkspaceIds)
    const workspaceById = new Map<string, WorkspaceRef>()
    for (const row of rows) {
      workspaceById.set(row.id, { id: row.id, name: row.name, slug: row.slug })
    }

    const result = new Map<string, WorkspaceRef[]>()
    for (const [userId, workspaceIds] of idsByUser.entries()) {
      const refs = workspaceIds.map((wsId) => workspaceById.get(wsId)).filter((ref): ref is WorkspaceRef => ref != null)
      if (refs.length > 0) result.set(userId, refs)
    }
    return result
  }
}

function summarizeOwner(workosUserId: string, user: WorkosUserSummary | null): WorkspaceOwnerSummary {
  if (!user) {
    return { workosUserId, email: null, name: null }
  }
  return {
    workosUserId,
    email: user.email,
    name: displayNameFromWorkos({ email: user.email, firstName: user.firstName, lastName: user.lastName }),
  }
}

function summarizeInviter(
  workosUserId: string | null,
  inviterById: Map<string, WorkosUserSummary>
): WorkspaceInvitationSummary["inviter"] {
  if (!workosUserId) return null
  const user = inviterById.get(workosUserId)
  if (!user) return { workosUserId, email: null, name: null }
  return {
    workosUserId,
    email: user.email,
    name: displayNameFromWorkos({ email: user.email, firstName: user.firstName, lastName: user.lastName }),
  }
}

export async function seedPlatformAdmins(pool: Pool, workosUserIds: string[]): Promise<void> {
  if (workosUserIds.length === 0) return
  await PlatformRoleRepository.upsertMany(
    pool,
    workosUserIds.map((id) => ({ workosUserId: id, role: "admin" }))
  )
  logger.info({ count: workosUserIds.length }, "Seeded platform admins from env")
}
