import type { Request, Response } from "express"
import {
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
  rolesGrant,
  type WorkspaceAssignableRole,
  type WorkspacePermissionSlug,
} from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import type { Invitation, InvitationService } from "../invitations"
import type { WorkspaceMemberService } from "../workspace-members"
import type { ClaimedUser, WorkspaceService } from "../workspaces"
import {
  changeMemberRoleSchema,
  createInvitationLinkSchema,
  createInvitationsSchema,
  invitationIdParamSchema,
  updateInvitationLinkSchema,
  userIdParamSchema,
} from "./schemas"
import { requireActingUser } from "./principal"
import { markdownLiteral, type ApprovalGate } from "./approval"

interface Dependencies {
  workspaceService: Pick<WorkspaceService, "getWorkspaceById">
  invitationService: InvitationService
  workspaceMemberService: WorkspaceMemberService
  approvalGate: ApprovalGate
}

function toWireInvitation(invitation: Invitation) {
  return {
    id: invitation.id,
    workspaceId: invitation.workspaceId,
    kind: invitation.kind,
    email: invitation.email,
    role: invitation.role,
    invitedBy: invitation.invitedBy,
    status: invitation.status,
    note: invitation.note,
    createdAt: invitation.createdAt.toISOString(),
    expiresAt: invitation.expiresAt?.toISOString() ?? null,
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    maxUses: invitation.maxUses,
    useCount: invitation.useCount,
  }
}

function describeEmails(emails: string[]): string {
  const [first, ...rest] = emails.map(markdownLiteral)
  if (rest.length === 0) return first
  return `${first} and ${rest.length} ${rest.length === 1 ? "other" : "others"}`
}

function describeRoleChange(
  name: string,
  currentPermissions: readonly WorkspacePermissionSlug[],
  role: WorkspaceAssignableRole
): string | null {
  if (rolesGrant([role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)) {
    return `make ${name} ${role === WORKSPACE_ROLE_SLUGS.OWNER ? "an owner" : "an admin"} of`
  }
  if (!currentPermissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)) return null
  const from = currentPermissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER) ? "owner" : "admin"
  return `change ${name} from ${from} to ${role} in`
}

function parseOptionalExpiry(value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value
  return new Date(value)
}

export function createMemberPublicApiHandlers({
  workspaceService,
  invitationService,
  workspaceMemberService,
  approvalGate,
}: Dependencies) {
  async function quotedWorkspaceName(workspaceId: string): Promise<string> {
    const workspace = await workspaceService.getWorkspaceById(workspaceId)
    return `"${markdownLiteral(workspace?.name ?? workspaceId)}"`
  }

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
        ? await approvalGate.requireApproval(
            req,
            "createInvitations",
            `invite ${describeEmails(emails)} as ${role} to ${await quotedWorkspaceName(workspaceId)}`,
            emails.map((email) => `- ${markdownLiteral(email)}`).join("\n")
          )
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
      const action = describeRoleChange(markdownLiteral(target.name), current, role)
      const consumeApproval = action
        ? await approvalGate.requireApproval(
            req,
            "changeMemberRole",
            `${action} ${await quotedWorkspaceName(workspaceId)}`
          )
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
      const consumeApproval = await approvalGate.requireApproval(
        req,
        "removeMember",
        `remove ${markdownLiteral(target.name)} from ${await quotedWorkspaceName(workspaceId)}`
      )
      await workspaceMemberService.remove(
        { workspaceId, actorWorkosUserId: actor.workosUserId, target },
        consumeApproval
      )
      res.status(204).end()
    },
  }
}
