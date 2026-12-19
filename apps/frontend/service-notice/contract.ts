export const SERVICE_NOTICE_ORIGIN = "https://app.threa.io"
export const SERVICE_NOTICE_PUBLIC_PATH = "/service-status.json"
export const SERVICE_NOTICE_OPS_PATH = "/ops/service-notice"
export const SERVICE_NOTICE_VERSION_HEADER = "Notice-Version"
export const SERVICE_NOTICE_MAX_LENGTH = 180
export const DEFAULT_SERVICE_NOTICE =
  "Threa is experiencing an outage. Messages and workspaces may be unavailable. We’re working to restore service."

export function parseServiceNotice(value: unknown): { message: string | null } | undefined {
  if (typeof value !== "object" || value === null || !("message" in value) || Object.keys(value).length !== 1) return
  const { message } = value
  if (message === null) return { message }
  if (typeof message !== "string" || /[\r\n\u0085\u2028\u2029]/.test(message)) return
  const trimmed = message.trim()
  if (trimmed.length > 0 && trimmed.length <= SERVICE_NOTICE_MAX_LENGTH) return { message: trimmed }
}

export function isStrongETag(value: unknown): value is string {
  return typeof value === "string" && value !== '"*"' && /^"[\x21\x23-\x7e]+"$/.test(value)
}
