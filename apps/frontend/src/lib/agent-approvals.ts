import {
  AgentApprovalOptionIds,
  WORKSPACE_PERMISSIONS,
  roleDisplayName,
  type AgentApprovalSubject,
  type DecisionOptionTone,
  type WorkspacePermissionSlug,
  type WorkspaceRoleSlug,
} from "@threahq/types"

export type ApprovalEffect = "gain" | "lose" | "neutral"

export interface ApprovalPresentation {
  approveLabel: string
  approvedLabel: string
  approveTone: "primary" | "destructive"
  effect: ApprovalEffect
}

export const APPROVAL_DENY_LABEL = "Deny"
export const APPROVAL_DENIED_LABEL = "Denied"
export const APPROVAL_NOTE_LABEL = "Note for your agent (optional)"
export const APPROVAL_NEW_KEY_LABEL = "New key"

export interface ApprovalOptionCopy {
  label: string
  outcomeLabel: string
  tone: DecisionOptionTone
}

export function approvalOptionCopy(presentation: ApprovalPresentation, optionId: string): ApprovalOptionCopy {
  if (optionId === AgentApprovalOptionIds.APPROVE) {
    return {
      label: presentation.approveLabel,
      outcomeLabel: presentation.approvedLabel,
      tone: presentation.approveTone,
    }
  }
  return { label: APPROVAL_DENY_LABEL, outcomeLabel: APPROVAL_DENIED_LABEL, tone: "neutral" }
}

const ROLE_RANK: Record<WorkspaceRoleSlug, number> = { guest: 0, member: 1, admin: 2, owner: 3 }

export function roleLabel(slug: WorkspaceRoleSlug): string {
  return roleDisplayName(slug).toLowerCase()
}

const SCOPE_NAMES = new Map<string, string>(
  WORKSPACE_PERMISSIONS.map((permission) => [permission.slug, permission.name])
)

export function scopeLabel(slug: WorkspacePermissionSlug): string {
  return SCOPE_NAMES.get(slug) ?? slug
}

export function approvalPresentation(subject: AgentApprovalSubject): ApprovalPresentation {
  switch (subject.kind) {
    case "removeMember":
      return { approveLabel: "Remove", approvedLabel: "Removed", approveTone: "destructive", effect: "lose" }
    case "inviteMembers":
      return {
        approveLabel: `Invite ${subject.emails.length}`,
        approvedLabel: "Invited",
        approveTone: "primary",
        effect: "gain",
      }
    case "changeMemberRole": {
      const role = roleLabel(subject.toRole)
      return {
        approveLabel: `Make ${role}`,
        approvedLabel: `Made ${role}`,
        approveTone: "primary",
        effect: ROLE_RANK[subject.toRole] > ROLE_RANK[subject.fromRole] ? "gain" : "neutral",
      }
    }
    case "archiveBot":
      return { approveLabel: "Archive", approvedLabel: "Archived", approveTone: "destructive", effect: "lose" }
    case "grantKeyAdminScopes":
      return { approveLabel: "Grant", approvedLabel: "Granted", approveTone: "primary", effect: "gain" }
    case "disconnectIntegration":
      return { approveLabel: "Disconnect", approvedLabel: "Disconnected", approveTone: "destructive", effect: "lose" }
    default: {
      const unreachable: never = subject
      return unreachable
    }
  }
}
