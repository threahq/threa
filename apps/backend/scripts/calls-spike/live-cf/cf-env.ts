import { CloudflareRealtimeApi } from "../../../src/features/calls"

export interface CfCreds {
  appId: string
  appSecret: string
  apiBase?: string
}

const NEEDS_CREDS_MESSAGE =
  "BLOCKED — needs a Cloudflare Realtime dev app.\n" +
  "Set CLOUDFLARE_REALTIME_APP_ID and CLOUDFLARE_REALTIME_APP_SECRET (and optionally\n" +
  "CLOUDFLARE_REALTIME_API_BASE) to run this live-CF probe. Until then this Half-B\n" +
  "script is unexecuted by design — see apps/backend/src/features/calls/CLOUDFLARE_API.md."

export function requireCfCreds(): CfCreds {
  const appId = process.env.CLOUDFLARE_REALTIME_APP_ID
  const appSecret = process.env.CLOUDFLARE_REALTIME_APP_SECRET
  if (!appId || !appSecret) {
    console.error(NEEDS_CREDS_MESSAGE)
    process.exit(2)
  }
  return { appId, appSecret, apiBase: process.env.CLOUDFLARE_REALTIME_API_BASE }
}

export function makeLiveCf(creds: CfCreds): CloudflareRealtimeApi {
  return new CloudflareRealtimeApi({
    appId: creds.appId,
    appSecret: creds.appSecret,
    apiBase: creds.apiBase,
    enabled: true,
  })
}

export async function cfFetch(
  creds: CfCreds,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  const base = (creds.apiBase ?? "https://rtc.live.cloudflare.com/v1/apps").replace(/\/$/, "")
  const res = await fetch(`${base}/${creds.appId}${path}`, {
    method,
    headers: { Authorization: `Bearer ${creds.appSecret}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = JSON.parse(text)
  } catch {
    json = text
  }
  return { status: res.status, json }
}
