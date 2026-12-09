import type { WorkosEventName } from "@threahq/backend-common"

export const AUTH_LOG_EVENT_POLLER_NAME = "auth-log-events"

export const AUTH_LOG_EVENT_TYPES = [
  "authentication.email_verification_succeeded",
  "authentication.magic_auth_failed",
  "authentication.magic_auth_succeeded",
  "authentication.mfa_succeeded",
  "authentication.oauth_failed",
  "authentication.oauth_succeeded",
  "authentication.passkey_failed",
  "authentication.passkey_succeeded",
  "authentication.password_failed",
  "authentication.password_succeeded",
  "authentication.sso_failed",
  "authentication.sso_succeeded",
  "authentication.radar_risk_detected",
  "session.created",
  "session.revoked",
  "user.created",
  "user.updated",
  "user.deleted",
  "organization_membership.created",
  "organization_membership.updated",
  "organization_membership.deleted",
  "invitation.created",
  "invitation.accepted",
  "invitation.revoked",
  "invitation.resent",
  "password_reset.created",
  "password_reset.succeeded",
  "magic_auth.created",
  "email_verification.created",
  "api_key.created",
  "api_key.revoked",
] as const satisfies readonly (WorkosEventName | "api_key.revoked")[]

export const AUTH_LOG_OUTCOMES = ["success", "denied"] as const
export type AuthLogOutcome = (typeof AUTH_LOG_OUTCOMES)[number]

export const AUTH_LOG_CP_CALLBACK_FAILED = "cp.callback_failed"
export const AUTH_LOG_CP_MAGIC_AUTH_VERIFY_FAILED = "cp.magic_auth_verify_failed"
export const AUTH_LOG_CP_BACKOFFICE_REQUEST = "cp.backoffice_request"
