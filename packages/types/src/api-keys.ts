import {
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_PERMISSIONS,
  type WorkspacePermission,
  type WorkspacePermissionSlug,
} from "./workspace-permissions"

export const API_KEY_ELIGIBLE_SCOPES: readonly [WorkspacePermissionSlug, ...WorkspacePermissionSlug[]] = [
  WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH,
  WORKSPACE_PERMISSION_SCOPES.STREAMS_READ,
  WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
  WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
  WORKSPACE_PERMISSION_SCOPES.USERS_READ,
  WORKSPACE_PERMISSION_SCOPES.MEMOS_READ,
  WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ,
  WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.LABELS_READ,
  WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.DOCS_READ,
  WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.AUDIT_READ,
  WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_READ,
  WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE,
  WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_READ,
  WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_READ,
  WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE,
]

export const API_KEY_NAME_MAX_LENGTH = 100

const ELIGIBLE_SCOPE_SET: ReadonlySet<WorkspacePermissionSlug> = new Set(API_KEY_ELIGIBLE_SCOPES)

export function isApiKeyEligibleScope(scope: WorkspacePermissionSlug): boolean {
  return ELIGIBLE_SCOPE_SET.has(scope)
}

export const API_KEY_ELIGIBLE_PICKER_SCOPES: readonly WorkspacePermission[] = WORKSPACE_PERMISSIONS.filter((p) =>
  ELIGIBLE_SCOPE_SET.has(p.slug)
)

export const SENT_VIA_API_PREFIX = "api_key:" as const

export function sentViaApiKey(keyId: string): string {
  return `${SENT_VIA_API_PREFIX}${keyId}`
}

export function sentViaWebhook(hookId: string): string {
  return `webhook:${hookId}`
}

export function isSentViaApi(sentVia: string | null): boolean {
  return sentVia != null && sentVia.startsWith(SENT_VIA_API_PREFIX)
}

export interface UserApiKey {
  id: string
  name: string
  keyPrefix: string
  scopes: WorkspacePermissionSlug[]
  apiVersion: string | null
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface CreateApiKeyInput {
  name: string
  scopes: WorkspacePermissionSlug[]
  expiresAt?: string | null
  apiVersion?: string | null
}

export interface CreateUserApiKeyResponse {
  key: UserApiKey
  value: string
}

export const BOT_KEY_PREFIX = "threa_bk_" as const

export interface BotApiKey {
  id: string
  botId: string
  name: string
  keyPrefix: string
  scopes: WorkspacePermissionSlug[]
  apiVersion: string | null
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface CreateBotApiKeyResponse {
  key: BotApiKey
  value: string
}

export interface IncomingWebhook {
  id: string
  botId: string
  streamId: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface CreateIncomingWebhookResponse {
  webhook: IncomingWebhook
  secret: string
}
