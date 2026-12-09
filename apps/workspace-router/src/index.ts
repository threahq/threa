import { INTERNAL_API_KEY_HEADER, ORIGINAL_HOST_HEADER } from "@threahq/types"

interface Env {
  WORKSPACE_REGIONS: KVNamespace
  REGIONS: string
  CONTROL_PLANE_URL?: string
  INTERNAL_API_KEY?: string
}

interface RegionConfig {
  apiUrl: string
  wsUrl: string
}

type RegionsMap = Record<string, RegionConfig>

const AUTH_ROUTE_RE = /^\/api\/auth\//
const INTEGRATION_CALLBACK_RE = /^\/api\/integrations\/[^/]+\/callback\/?$/
const GITHUB_WEBHOOK_RE = /^\/api\/integrations\/github\/webhook\/?$/
const WORKSPACES_COLLECTION_RE = /^\/api\/workspaces\/?$/
const REGIONS_ROUTE_RE = /^\/api\/regions\/?$/
const ACCOUNTS_ROUTE_RE = /^\/api\/accounts(?:\/.*)?$/
const DEV_AUTH_ROUTE_RE = /^\/(?:test-auth-login|api\/dev\/login)\/?$/
const INVITATION_ACCEPT_RE = /^\/api\/invitations\/[^/]+\/accept$/
const INVITATION_LOOKUP_RE = /^\/api\/invitations\/lookup$/
const INVITATION_CLAIM_RE = /^\/api\/invitations\/claim$/
const WAITLIST_ROUTE_RE = /^\/api\/waitlist\/?$/
const OAUTH_DEVICE_ROUTE_RE = /^\/api\/oauth\/(?:device_authorization|token)$/
const BOT_CONNECT_ROUTE_RE = /^\/api\/bot-connect\/(?:lookup|approve|deny)$/
const STREAM_CONNECTION_LOOKUP_RE = /^\/api\/stream-connections\/lookup$/

const WORKSPACE_ROUTE_RE = /^\/api\/workspaces\/([^/]+)(?:\/.+)?$/
const PUBLIC_API_ROUTE_RE = /^\/api\/v1\/workspaces\/([^/]+)(?:\/.+)?$/
const DEV_WORKSPACE_ROUTE_RE = /^\/api\/dev\/workspaces\/([^/]+)(?:\/.+)?$/

const CONFIG_ROUTE_RE = /^\/api\/workspaces\/([^/]+)\/config$/

const RETIRED_SESSION_COOKIE_NAMES = [
  "wos_session_staging",
  "wos_session_staging_alt_0",
  "wos_session_staging_alt_1",
  "wos_session_staging_alt_2",
]

let cachedRegionsRaw: string | null = null
let cachedRegions: RegionsMap | null = null

function getRegionsFromEnv(raw: string): RegionsMap {
  if (raw === cachedRegionsRaw && cachedRegions) return cachedRegions
  cachedRegions = parseRegions(raw)
  cachedRegionsRaw = raw
  return cachedRegions
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await routeRequest(request, env)
    return expireRetiredSessionCookies(request, response)
  },
}

async function routeRequest(request: Request, env: Env): Promise<Response> {
  const regions = getRegionsFromEnv(env.REGIONS)
  const url = new URL(request.url)
  const path = url.pathname

  if (path === "/readyz" && request.method === "GET") {
    return new Response("OK", { status: 200 })
  }

  if (env.CONTROL_PLANE_URL) {
    const method = request.method
    if (
      AUTH_ROUTE_RE.test(path) ||
      ACCOUNTS_ROUTE_RE.test(path) ||
      INTEGRATION_CALLBACK_RE.test(path) ||
      (GITHUB_WEBHOOK_RE.test(path) && method === "POST") ||
      (WORKSPACES_COLLECTION_RE.test(path) && (method === "GET" || method === "POST")) ||
      REGIONS_ROUTE_RE.test(path) ||
      DEV_AUTH_ROUTE_RE.test(path) ||
      (INVITATION_ACCEPT_RE.test(path) && method === "POST") ||
      (INVITATION_LOOKUP_RE.test(path) && method === "GET") ||
      (INVITATION_CLAIM_RE.test(path) && method === "POST") ||
      (WAITLIST_ROUTE_RE.test(path) && (method === "POST" || method === "OPTIONS")) ||
      (OAUTH_DEVICE_ROUTE_RE.test(path) && method === "POST") ||
      (BOT_CONNECT_ROUTE_RE.test(path) && (method === "GET" || method === "POST")) ||
      (STREAM_CONNECTION_LOOKUP_RE.test(path) && method === "GET")
    ) {
      try {
        return await proxyRequest(request, env.CONTROL_PLANE_URL)
      } catch {
        return errorResponse(502, "Control plane unavailable")
      }
    }
  }

  const configMatch = path.match(CONFIG_ROUTE_RE)
  if (configMatch && request.method === "GET") {
    return handleConfigRequest(configMatch[1], regions, env)
  }

  const publicApiMatch = path.match(PUBLIC_API_ROUTE_RE)
  if (publicApiMatch) {
    return routeWorkspaceRequest(request, publicApiMatch[1], regions, env)
  }

  const workspaceMatch = path.match(WORKSPACE_ROUTE_RE)
  if (workspaceMatch) {
    return routeWorkspaceRequest(request, workspaceMatch[1], regions, env)
  }

  const devWorkspaceMatch = path.match(DEV_WORKSPACE_ROUTE_RE)
  if (devWorkspaceMatch) {
    return routeWorkspaceRequest(request, devWorkspaceMatch[1], regions, env)
  }

  return errorResponse(404, "Not found")
}

function parseRegions(raw: string): RegionsMap {
  if (!raw) throw new Error("REGIONS env var is empty or missing")
  try {
    return JSON.parse(raw) as RegionsMap
  } catch (e) {
    throw new Error(`REGIONS env var is not valid JSON: ${(e as Error).message}`)
  }
}

const REGION_CACHE_TTL_MS = 5 * 60 * 1000
const REGION_NEGATIVE_TTL_MS = 30 * 1000
const REGION_CACHE_MAX_ENTRIES = 5000
const regionCache = new Map<string, { region: string | null; expiresAt: number }>()

export function clearRegionCache(): void {
  regionCache.clear()
}

function cacheRegion(workspaceId: string, region: string | null): void {
  if (regionCache.size >= REGION_CACHE_MAX_ENTRIES) regionCache.clear()
  regionCache.set(workspaceId, {
    region,
    expiresAt: Date.now() + (region ? REGION_CACHE_TTL_MS : REGION_NEGATIVE_TTL_MS),
  })
}

async function resolveRegion(workspaceId: string, env: Env): Promise<string | null> {
  const held = regionCache.get(workspaceId)
  if (held && held.expiresAt > Date.now()) return held.region

  const cached = await env.WORKSPACE_REGIONS.get(workspaceId)
  if (cached) {
    cacheRegion(workspaceId, cached)
    return cached
  }

  if (!env.CONTROL_PLANE_URL || !env.INTERNAL_API_KEY) return null

  const res = await fetch(`${env.CONTROL_PLANE_URL}/internal/workspaces/${workspaceId}/region`, {
    headers: { [INTERNAL_API_KEY_HEADER]: env.INTERNAL_API_KEY },
  })
  if (!res.ok) {
    cacheRegion(workspaceId, null)
    return null
  }

  const { region } = (await res.json()) as { region: string }
  await env.WORKSPACE_REGIONS.put(workspaceId, region)
  cacheRegion(workspaceId, region)
  return region
}

function getRegionConfig(region: string, regions: RegionsMap): RegionConfig | null {
  return regions[region] ?? null
}

async function handleConfigRequest(workspaceId: string, regions: RegionsMap, env: Env): Promise<Response> {
  const region = await resolveRegion(workspaceId, env)
  if (!region) {
    return errorResponse(404, "Workspace not found")
  }

  const config = getRegionConfig(region, regions)
  if (!config) {
    return errorResponse(502, "Region not configured")
  }

  return Response.json({ region, wsUrl: config.wsUrl })
}

async function routeWorkspaceRequest(
  request: Request,
  workspaceId: string,
  regions: RegionsMap,
  env: Env
): Promise<Response> {
  const region = await resolveRegion(workspaceId, env)
  if (!region) {
    return errorResponse(404, "Workspace not found")
  }

  const config = getRegionConfig(region, regions)
  if (!config) {
    return errorResponse(502, "Region not configured")
  }

  try {
    return await proxyRequest(request, config.apiUrl)
  } catch (error) {
    console.error(`Region ${region} unreachable for ${request.method} ${new URL(request.url).pathname}`, error)
    return errorResponse(502, "Region unavailable")
  }
}

function isLocalProxyTarget(targetBaseUrl: string): boolean {
  try {
    const { hostname } = new URL(targetBaseUrl)
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
  } catch {
    return false
  }
}

async function proxyRequest(request: Request, targetBaseUrl: string): Promise<Response> {
  const url = new URL(request.url)
  const targetUrl = new URL(url.pathname + url.search, targetBaseUrl)

  const headers = new Headers(request.headers)
  const preserveUpstreamForwardedHeaders = isLocalProxyTarget(targetBaseUrl)
  const forwardedHost = preserveUpstreamForwardedHeaders ? request.headers.get("X-Forwarded-Host") : null
  const forwardedProto = preserveUpstreamForwardedHeaders ? request.headers.get("X-Forwarded-Proto") : null
  const forwardedPort = preserveUpstreamForwardedHeaders ? request.headers.get("X-Forwarded-Port") : null

  headers.set("X-Forwarded-Host", forwardedHost ?? url.host)
  headers.set(ORIGINAL_HOST_HEADER, forwardedHost ?? url.host)
  headers.set("X-Forwarded-Proto", forwardedProto ?? url.protocol.replace(":", ""))

  if (forwardedPort) {
    headers.set("X-Forwarded-Port", forwardedPort)
  } else if (url.port) {
    headers.set("X-Forwarded-Port", url.port)
  } else {
    headers.delete("X-Forwarded-Port")
  }

  const clientIp = request.headers.get("CF-Connecting-IP")
  if (clientIp) {
    headers.set("X-Forwarded-For", clientIp)
  } else {
    headers.delete("X-Forwarded-For")
  }

  headers.delete("host")

  return fetch(targetUrl.toString(), {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
  })
}

function expireRetiredSessionCookies(request: Request, response: Response): Response {
  if (new URL(request.url).hostname !== "app.threa.io") return response

  const responseHeaders = new Headers(response.headers)
  for (const name of RETIRED_SESSION_COOKIE_NAMES) {
    responseHeaders.append(
      "Set-Cookie",
      `${name}=; Path=/; Domain=.threa.io; Max-Age=0; Secure; HttpOnly; SameSite=Lax`
    )
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  })
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status })
}
