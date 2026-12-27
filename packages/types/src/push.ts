export const PUSH_PROVIDER_OUTCOMES = {
  ACCEPTED: "accepted",
  REGISTRATION_GONE: "registration_gone",
  REJECTED: "rejected",
  UNREACHABLE: "unreachable",
  INVALID_REGISTRATION: "invalid_registration",
} as const

export type PushProviderOutcome = (typeof PUSH_PROVIDER_OUTCOMES)[keyof typeof PUSH_PROVIDER_OUTCOMES]

export interface PushTestDeviceResult {
  subscriptionId: string
  deviceKey: string
  userAgent: string | null
  outcome: PushProviderOutcome
  statusCode: number | null
}

export interface PushTestResponse {
  testId: string
  attempted: number
  accepted: number
  failed: number
  delivered: number
  devices: PushTestDeviceResult[]
  progress?: { expiresAt: string } | null
}

export const PUSH_RECEIPT_STAGES = {
  RECEIVED: "received",
  NOTIFICATION_CREATED: "notification_created",
  CREATION_FAILED: "creation_failed",
  SUPPRESSED: "suppressed",
} as const

export type PushReceiptStage = (typeof PUSH_RECEIPT_STAGES)[keyof typeof PUSH_RECEIPT_STAGES]

export const PUSH_RECEIPT_SUPPRESSION_REASONS = {
  PRESENCE: "presence",
  READ: "read",
} as const

export type PushReceiptSuppressionReason =
  (typeof PUSH_RECEIPT_SUPPRESSION_REASONS)[keyof typeof PUSH_RECEIPT_SUPPRESSION_REASONS]

export const PUSH_RECEIPT_SW_VERSION = 1

export const PUSH_RECEIPT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export interface PushReceiptRequest {
  token: string
  stage: PushReceiptStage
  reason?: PushReceiptSuppressionReason
}

export function pushReceiptPath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/push/receipts`
}

export function pushTestProgressPath(workspaceId: string, testId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/push/test/${encodeURIComponent(testId)}`
}

const PUSH_REQUEST_PATH = /^\/api\/(?:workspaces\/[^/]*\/)?push(?:\/|$)/i

export function isPushRequestPath(pathname: string): boolean {
  return PUSH_REQUEST_PATH.test(pathname)
}

export interface PushTestDeviceProgress {
  subscriptionId: string
  deviceKey: string
  userAgent: string | null
  outcome: PushProviderOutcome | null
  statusCode: number | null
  receipt: {
    expected: boolean
    stage: PushReceiptStage | null
    reason: PushReceiptSuppressionReason | null
  }
}

export interface PushTestProgress {
  testId: string
  expiresAt: string
  devices: PushTestDeviceProgress[]
}
