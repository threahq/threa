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
  approveTone: "primary" | "destructive"
  effect: ApprovalEffect
}

export const APPROVAL_NOTE_LABEL = "Note for your agent (optional)"
export const APPROVAL_NEW_KEY_LABEL = "New key"

export interface ApprovalOptionCopy {
  label: string
  outcomeLabel: string
  tone: DecisionOptionTone
}

// The outcome reads "Approved", not the action's past tense: the action runs only when the agent retries with the token.
export function approvalOptionCopy(presentation: ApprovalPresentation, optionId: string): ApprovalOptionCopy {
  if (optionId === AgentApprovalOptionIds.APPROVE) {
    return { label: presentation.approveLabel, outcomeLabel: "Approved", tone: presentation.approveTone }
  }
  return { label: "Deny", outcomeLabel: "Denied", tone: "neutral" }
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

// Null for a kind this client doesn't know, which a cached older client gets from a newer server: the card then renders its plain title and body.
export function approvalPresentation(subject: AgentApprovalSubject): ApprovalPresentation | null {
  switch (subject.kind) {
    case "removeMember":
      return { approveLabel: "Remove", approveTone: "destructive", effect: "lose" }
    case "inviteMembers":
      return { approveLabel: `Invite ${subject.emails.length}`, approveTone: "primary", effect: "gain" }
    case "changeMemberRole":
      return {
        approveLabel: `Make ${roleLabel(subject.toRole)}`,
        approveTone: "primary",
        effect: ROLE_RANK[subject.toRole] > ROLE_RANK[subject.fromRole] ? "gain" : "neutral",
      }
    case "archiveBot":
      return { approveLabel: "Archive", approveTone: "destructive", effect: "lose" }
    case "grantKeyAdminScopes":
      return { approveLabel: "Grant", approveTone: "primary", effect: "gain" }
    case "disconnectIntegration":
      return { approveLabel: "Disconnect", approveTone: "destructive", effect: "lose" }
    default: {
      subject satisfies never
      return null
    }
  }
}
