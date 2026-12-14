import type { Request, Response } from "express"
import {
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
  isApiKeyAdminScope,
  permissionsForRole,
  rolesGrant,
  type WorkspaceAssignableRole,
  type WorkspacePermissionSlug,
  type WorkspaceRoleSlug,
} from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import { toWireInvitation, type InvitationService } from "../invitations"
import type { WorkspaceMemberService } from "../workspace-members"
import type { ClaimedUser } from "../workspaces"
import {
  changeMemberRoleSchema,
  createInvitationLinkSchema,
  createInvitationsSchema,
  invitationIdParamSchema,
  updateInvitationLinkSchema,
  userIdParamSchema,
} from "./schemas"
import { requireActingUser } from "./principal"
import type { ApprovalGate } from "./approval"

interface Dependencies {
  invitationService: InvitationService
  workspaceMemberService: WorkspaceMemberService
  approvalGate: ApprovalGate
}

function needsRoleChangeApproval(
  currentPermissions: readonly WorkspacePermissionSlug[],
  role: WorkspaceAssignableRole
): boolean {
  return (
    rolesGrant([role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN) ||
    currentPermissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
  )
}

function roleFromPermissions(permissions: readonly WorkspacePermissionSlug[]): WorkspaceRoleSlug {
  if (permissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)) return WORKSPACE_ROLE_SLUGS.OWNER
  if (permissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)) return WORKSPACE_ROLE_SLUGS.ADMIN
  if (permissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)) return WORKSPACE_ROLE_SLUGS.MEMBER
  return WORKSPACE_ROLE_SLUGS.GUEST
}

function gainedAdminScopes(
  currentPermissions: readonly WorkspacePermissionSlug[],
  role: WorkspaceAssignableRole
): WorkspacePermissionSlug[] {
  return permissionsForRole(role).filter(
    (scope) =>
      !currentPermissions.includes(scope) &&
      (isApiKeyAdminScope(scope) || scope === WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)
  )
}

function parseOptionalExpiry(value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value
  return new Date(value)
}

function uniqueEmails(emails: string[]): string[] {
  const seen = new Set<string>()
  return emails.filter((email) => {
    const key = email.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function createMemberPublicApiHandlers({
  invitationService,
  workspaceMemberService,
  approvalGate,
}: Dependencies) {
  async function resolveTarget(req: Request): Promise<ClaimedUser> {
    const { userId } = validateRequest(userIdParamSchema, req.params)
    return workspaceMemberService.resolveTarget(req.workspaceId!, userId)
  }

  return {
    async listInvitations(req: Request, res: Response) {
      const invitations = await invitationService.listInvitations(req.workspaceId!)
      res.json({ data: invitations.map(toWireInvitation) })
    },

    async createInvitations(req: Request, res: Response) {
      const { emails, role } = validateRequest(createInvitationsSchema, req.body)
      const invitedBy = requireActingUser(req, "manage workspace members").id
      const workspaceId = req.workspaceId!
      const consumeApproval = rolesGrant([role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
        ? await approvalGate.requireApproval(req, "createInvitations", async () => ({
            kind: "inviteMembers",
            emails: uniqueEmails(emails),
            role,
          }))
        : undefined
      const result = await invitationService.sendInvitations({ workspaceId, invitedBy, emails, role }, consumeApproval)
      res.status(201).json({ data: { sent: result.sent.map(toWireInvitation), skipped: result.skipped } })
    },

    async createInvitationLink(req: Request, res: Response) {
      const data = validateRequest(createInvitationLinkSchema, req.body)
      const { invitation, token } = await invitationService.createLink({
        workspaceId: req.workspaceId!,
        invitedBy: requireActingUser(req, "manage workspace members").id,
        role: data.role,
        note: data.note || null,
        maxUses: data.maxUses,
        expiresAt: parseOptionalExpiry(data.expiresAt),
      })
      res.status(201).json({ data: { invitation: toWireInvitation(invitation), token } })
    },

    async updateInvitationLink(req: Request, res: Response) {
      const { invitationId } = validateRequest(invitationIdParamSchema, req.params)
      const data = validateRequest(updateInvitationLinkSchema, req.body)
      const invitation = await invitationService.updateLink({
        workspaceId: req.workspaceId!,
        invitationId,
        maxUses: data.maxUses,
        expiresAt: parseOptionalExpiry(data.expiresAt),
      })
      if (!invitation) {
        throw new HttpError("Invitation link cannot be updated", { status: 409, code: "INVITATION_NOT_EDITABLE" })
      }
      res.json({ data: toWireInvitation(invitation) })
    },

    async revokeInvitation(req: Request, res: Response) {
      const { invitationId } = validateRequest(invitationIdParamSchema, req.params)
      if (!(await invitationService.revokeInvitation(invitationId, req.workspaceId!))) {
        throw new HttpError("Invitation not found or already processed", { status: 404, code: "NOT_FOUND" })
      }
      res.status(204).end()
    },

    async resendInvitation(req: Request, res: Response) {
      const { invitationId } = validateRequest(invitationIdParamSchema, req.params)
      const invitation = await invitationService.resendInvitation(invitationId, req.workspaceId!)
      if (!invitation) {
        throw new HttpError("Invitation not found or not pending", { status: 404, code: "NOT_FOUND" })
      }
      res.json({ data: toWireInvitation(invitation) })
    },

    async changeMemberRole(req: Request, res: Response) {
      const { role } = validateRequest(changeMemberRoleSchema, req.body)
      const actor = requireActingUser(req, "manage workspace members")
      const target = await resolveTarget(req)
      const workspaceId = req.workspaceId!
      const current = await workspaceMemberService.currentPermissions(workspaceId, target)
      const consumeApproval = needsRoleChangeApproval(current, role)
        ? await approvalGate.requireApproval(req, "changeMemberRole", async () => ({
            kind: "changeMemberRole",
            member: { userId: target.id, name: target.name },
            fromRole: roleFromPermissions(current),
            toRole: role,
            gainedScopes: gainedAdminScopes(current, role),
          }))
        : undefined
      await workspaceMemberService.changeRole(
        { workspaceId, actorWorkosUserId: actor.workosUserId, target, roleSlug: role },
        consumeApproval
      )
      res.status(204).end()
    },

    async removeMember(req: Request, res: Response) {
      const actor = requireActingUser(req, "manage workspace members")
      const target = await resolveTarget(req)
      const workspaceId = req.workspaceId!
      const consumeApproval = await approvalGate.requireApproval(req, "removeMember", async () => ({
        kind: "removeMember",
        member: { userId: target.id, name: target.name },
        ...(await workspaceMemberService.removalImpact(workspaceId, target)),
      }))
      await workspaceMemberService.remove(
        { workspaceId, actorWorkosUserId: actor.workosUserId, target },
        consumeApproval
      )
      res.status(204).end()
    },
  }
}
