import type { WorkspaceIntegrationProvider } from "./constants"
import type {
  WorkspaceAssignableRole,
  WorkspaceInvitableRole,
  WorkspacePermissionSlug,
  WorkspaceRoleSlug,
} from "./workspace-permissions"

export const AGENT_APPROVAL_KINDS = [
  "removeMember",
  "inviteMembers",
  "changeMemberRole",
  "archiveBot",
  "grantKeyAdminScopes",
  "disconnectIntegration",
] as const
export type AgentApprovalKind = (typeof AGENT_APPROVAL_KINDS)[number]
export const AGENT_APPROVAL_NAMES_MAX = 3

export interface NamedSample {
  names: string[]
  count: number
}

export type AgentApprovalSubject =
  | {
      kind: "removeMember"
      member: { userId: string; name: string }
      revokedKeys: NamedSample
      messageCount: number
      channelCount: number
      dmCount: number
    }
  | { kind: "inviteMembers"; emails: string[]; role: WorkspaceInvitableRole }
  | {
      kind: "changeMemberRole"
      member: { userId: string; name: string }
      fromRole: WorkspaceRoleSlug
      toRole: WorkspaceAssignableRole
      gainedScopes: WorkspacePermissionSlug[]
    }
  | {
      kind: "archiveBot"
      bot: { id: string; name: string }
      revokedKeys: NamedSample
      channelStreamIds: string[]
      channelCount: number
    }
  | {
      kind: "grantKeyAdminScopes"
      key: { id: string | null; name: string }
      isRequestingKey: boolean
      addedScopes: WorkspacePermissionSlug[]
      keptScopes: WorkspacePermissionSlug[]
      expiresAt: string | null
    }
  | {
      kind: "disconnectIntegration"
      provider: WorkspaceIntegrationProvider
      accountName: string | null
      repositories: NamedSample
    }

export interface AgentApprovalCard {
  requesterKeyName: string
  subject: AgentApprovalSubject
}
