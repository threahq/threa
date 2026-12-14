import type { WorkspaceIntegrationProvider } from "./constants"
import type {
  WorkspaceAssignableRole,
  WorkspaceInvitableRole,
  WorkspacePermissionSlug,
  WorkspaceRoleSlug,
} from "./workspace-permissions"

export const AGENT_APPROVAL_NAMES_MAX = 3

export interface NamedSample {
  names: string[]
  count: number
}

export function sampleNames(names: readonly string[]): NamedSample {
  return { names: names.slice(0, AGENT_APPROVAL_NAMES_MAX), count: names.length }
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
    }
  | {
      kind: "grantKeyAdminScopes"
      key: { id: string | null; name: string }
      addedScopes: WorkspacePermissionSlug[]
      alsoGrantedScopes: WorkspacePermissionSlug[]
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
