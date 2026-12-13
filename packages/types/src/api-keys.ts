import { WORKSPACE_PERMISSION_SCOPES, type WorkspacePermissionSlug } from "./workspace-permissions"

type ScopeList = readonly [WorkspacePermissionSlug, ...WorkspacePermissionSlug[]]

/** Scopes a bot key can hold. Bot keys are shared automations, so they never carry admin scopes. */
export const BOT_API_KEY_ELIGIBLE_SCOPES: ScopeList = [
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

/**
 * Admin scopes only a user key can hold. A user key's scopes are intersected with its owner's live
 * permissions, so these grant nothing on a non-admin's key. workspace:owner is never key-eligible.
 */
export const API_KEY_ADMIN_SCOPES: ScopeList = [
  WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE,
  WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE,
  WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_SHARED,
  WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN,
]

/** Scopes a user key can hold: every bot-eligible scope plus the admin scopes. A superset of the bot list. */
export const USER_API_KEY_ELIGIBLE_SCOPES: ScopeList = [...BOT_API_KEY_ELIGIBLE_SCOPES, ...API_KEY_ADMIN_SCOPES]

export type ApiKeyKind = "user" | "bot"

const ELIGIBLE_SCOPE_SETS: Record<ApiKeyKind, ReadonlySet<WorkspacePermissionSlug>> = {
  user: new Set(USER_API_KEY_ELIGIBLE_SCOPES),
  bot: new Set(BOT_API_KEY_ELIGIBLE_SCOPES),
}

export function apiKeyEligibleScopes(kind: ApiKeyKind): ScopeList {
  return kind === "user" ? USER_API_KEY_ELIGIBLE_SCOPES : BOT_API_KEY_ELIGIBLE_SCOPES
}

export function isApiKeyEligibleScope(kind: ApiKeyKind, scope: WorkspacePermissionSlug): boolean {
  return ELIGIBLE_SCOPE_SETS[kind].has(scope)
}

const ADMIN_SCOPE_SET: ReadonlySet<WorkspacePermissionSlug> = new Set(API_KEY_ADMIN_SCOPES)

export function isApiKeyAdminScope(scope: WorkspacePermissionSlug): boolean {
  return ADMIN_SCOPE_SET.has(scope)
}

/** An API key holding any admin scope must expire, and no later than this many days out. */
export const ADMIN_API_KEY_MAX_EXPIRY_DAYS = 90

const DAY_MS = 24 * 60 * 60 * 1000

export type AdminApiKeyExpiryViolation = "ADMIN_KEY_EXPIRY_REQUIRED" | "ADMIN_KEY_EXPIRY_TOO_LONG"

/** Latest expiry an admin-scoped key may have when checked at `now`. */
export function adminApiKeyMaxExpiry(now: Date): Date {
  return new Date(now.getTime() + ADMIN_API_KEY_MAX_EXPIRY_DAYS * DAY_MS)
}

/** Returns why `scopes` + `expiresAt` breaks the admin-key expiry rule, or null when it holds. */
export function adminApiKeyExpiryViolation(
  scopes: Iterable<WorkspacePermissionSlug>,
  expiresAt: Date | null,
  now: Date
): AdminApiKeyExpiryViolation | null {
  if (![...scopes].some(isApiKeyAdminScope)) return null
  if (expiresAt === null) return "ADMIN_KEY_EXPIRY_REQUIRED"
  if (expiresAt.getTime() > adminApiKeyMaxExpiry(now).getTime()) return "ADMIN_KEY_EXPIRY_TOO_LONG"
  return null
}

export const API_KEY_NAME_MAX_LENGTH = 100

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
