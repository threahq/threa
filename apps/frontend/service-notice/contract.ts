import { isHostedRegion, type HostedRegion } from "../src/lib/regions"

export const SERVICE_NOTICE_ORIGIN = "https://app.threa.io"
export const SERVICE_NOTICE_PUBLIC_PATH = "/service-status.json"
export const SERVICE_NOTICE_OPS_PATH = "/ops/service-notice"
export const SERVICE_NOTICE_VERSION_HEADER = "Notice-Version"
export const SERVICE_NOTICE_MAX_LENGTH = 180
export const DEFAULT_SERVICE_NOTICE =
  "Threa is experiencing an outage. Messages and workspaces may be unavailable. We’re working to restore service."

export interface ServiceNotice {
  message: string | null
  regions?: Partial<Record<HostedRegion, string>>
}

export interface ServiceNoticeUpdate {
  message: string | null
  region?: HostedRegion
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseMessage(message: unknown): string | null | undefined {
  if (message === null) return null
  if (typeof message !== "string" || /[\r\n\u0085\u2028\u2029]/.test(message)) return
  const trimmed = message.trim()
  if (trimmed.length > 0 && trimmed.length <= SERVICE_NOTICE_MAX_LENGTH) return trimmed
}

export function parseServiceNotice(value: unknown): ServiceNotice | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "message" && key !== "regions")) return
  const message = parseMessage(value.message)
  if (message === undefined || message !== value.message) return
  if (!("regions" in value)) return { message }
  if (!isRecord(value.regions)) return

  const regions: ServiceNotice["regions"] = {}
  for (const [region, text] of Object.entries(value.regions)) {
    const parsed = parseMessage(text)
    if (!isHostedRegion(region) || typeof parsed !== "string" || parsed !== text) return
    regions[region] = parsed
  }
  return Object.keys(regions).length ? { message, regions } : { message }
}

export function parseServiceNoticeUpdate(value: unknown): ServiceNoticeUpdate | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "message" && key !== "region")) return
  const message = parseMessage(value.message)
  if (message === undefined) return
  if (!("region" in value)) return { message }
  if (isHostedRegion(value.region)) return { message, region: value.region }
}

export function applyServiceNoticeUpdate(current: ServiceNotice, update: ServiceNoticeUpdate): ServiceNotice {
  const { message, region } = update
  if (!region) return current.regions ? { message, regions: current.regions } : { message }

  const regions = { ...current.regions }
  if (message === null) delete regions[region]
  else regions[region] = message
  return Object.keys(regions).length ? { message: current.message, regions } : { message: current.message }
}

export function isStrongETag(value: unknown): value is string {
  return typeof value === "string" && value !== '"*"' && /^"[\x21\x23-\x7e]+"$/.test(value)
}
