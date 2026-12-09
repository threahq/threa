import type { WorkosEvent } from "@threahq/backend-common"
import type { AuthLogOutcome } from "./constants"

export interface AuthLogRowInput {
  occurredAt: Date
  workosEventId: string | null
  eventType: string
  workosUserId: string | null
  email: string | null
  organizationId: string | null
  impersonatorEmail: string | null
  ip: string | null
  userAgent: string | null
  outcome: AuthLogOutcome
  detail: Record<string, unknown> | null
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function outcomeFor(eventType: string): AuthLogOutcome {
  if (eventType.endsWith("_failed")) return "denied"
  return "success"
}

function detailFor(data: Record<string, unknown>): Record<string, unknown> | null {
  const detail: Record<string, unknown> = {}
  const authMethod = str(data.authMethod)
  if (authMethod) detail.authMethod = authMethod
  const type = str(data.type)
  if (type) detail.type = type
  const status = str(data.status)
  if (status) detail.status = status
  const action = str(data.action)
  if (action) detail.action = action
  const error = data.error
  if (error && typeof error === "object") {
    const code = str((error as Record<string, unknown>).code)
    if (code) detail.errorCode = code
  }
  return Object.keys(detail).length > 0 ? detail : null
}

export function mapWorkosEventToAuthLogRow(event: WorkosEvent): AuthLogRowInput {
  const data = (event.data ?? {}) as Record<string, unknown>

  const isUserObject = str(data.object) === "user"
  const workosUserId = str(data.userId) ?? (isUserObject ? str(data.id) : null)

  const owner = data.owner
  const ownerId = owner && typeof owner === "object" ? str((owner as Record<string, unknown>).id) : null
  const sso = data.sso
  const ssoOrgId = sso && typeof sso === "object" ? str((sso as Record<string, unknown>).organizationId) : null
  const organizationId = str(data.organizationId) ?? ssoOrgId ?? ownerId

  const impersonator = data.impersonator
  const impersonatorEmail =
    impersonator && typeof impersonator === "object" ? str((impersonator as Record<string, unknown>).email) : null

  return {
    occurredAt: new Date(event.createdAt),
    workosEventId: event.id,
    eventType: event.event,
    workosUserId,
    email: str(data.email),
    organizationId,
    impersonatorEmail,
    ip: str(data.ipAddress),
    userAgent: str(data.userAgent),
    outcome: outcomeFor(event.event),
    detail: detailFor(data),
  }
}
