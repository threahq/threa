import * as dns from "dns/promises"
import * as ipaddr from "ipaddr.js"
import { resolveFetchUserAgent } from "@threahq/types"
import { logger } from "./logger"
import { composeAbortSignal } from "./research/research-support"

const MAX_REDIRECTS = 5

const BLOCKED_RANGES = new Set([
  "unspecified",
  "loopback",
  "private",
  "linkLocal",
  "multicast",
  "reserved",
  "carrierGradeNat",
  "discard",
  "uniqueLocal",
  "ipv4Mapped",
  "rfc6052",
  "rfc6145",
  "benchmarking",
  "amt",
  "as112",
  "deprecated",
  "orchid",
  "6to4",
  "teredo",
])

/** Private, reserved or otherwise non-public addresses in any notation ipaddr.js parses; unparseable counts as unsafe. */
function isPrivateOrReservedIP(ip: string): boolean {
  try {
    const addr = ipaddr.parse(ip)
    if (BLOCKED_RANGES.has(addr.range())) return true
    if (addr.kind() === "ipv6") {
      const ipv6 = addr as ipaddr.IPv6
      if (ipv6.isIPv4MappedAddress()) return isPrivateOrReservedIP(ipv6.toIPv4Address().toString())
    }
    return false
  } catch {
    return true
  }
}

/**
 * The synchronous half of the check: literal internal hostnames and bare private or reserved addresses. Null
 * means nothing is obviously internal; the DNS half in `validateUrlWithDns` still has to pass.
 */
export function staticInternalHostReason(rawHostname: string): string | null {
  const hostname = rawHostname.toLowerCase().replace(/\.$/, "")
  if (hostname === "localhost") {
    return "Access to private or reserved IP addresses is not allowed."
  }
  if (
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".corp") ||
    hostname.endsWith(".lan")
  ) {
    return "Access to internal hostnames is not allowed."
  }
  const cleanHostname = hostname.replace(/^\[|\]$/g, "")
  if (ipaddr.isValid(cleanHostname) && isPrivateOrReservedIP(cleanHostname)) {
    return "Access to private or reserved IP addresses is not allowed."
  }
  return null
}

/** Why a URL may not be requested. `unresolved`: its host has no address to check, which may be transient. */
export interface UrlRefusal {
  reason: string
  unresolved: boolean
}

function refused(reason: string, unresolved = false): UrlRefusal {
  return { reason, unresolved }
}

/** Null when the URL is http(s) and every address its host resolves to is public; fails closed otherwise. */
export async function validateUrlWithDns(urlString: string): Promise<UrlRefusal | null> {
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return refused("Invalid URL format.")
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    return refused(`Unsupported protocol: ${url.protocol}. Only HTTP and HTTPS are allowed.`)
  }
  if (url.username || url.password) return refused("URLs with credentials are not allowed.")

  const staticReason = staticInternalHostReason(url.hostname)
  if (staticReason) return refused(staticReason)

  const cleanHostname = url.hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "")
  if (ipaddr.isValid(cleanHostname)) return null

  try {
    const [ipv4Result, ipv6Result] = await Promise.allSettled([
      dns.resolve4(cleanHostname),
      dns.resolve6(cleanHostname),
    ])
    const allAddresses: string[] = []
    if (ipv4Result.status === "fulfilled") allAddresses.push(...ipv4Result.value)
    if (ipv6Result.status === "fulfilled") allAddresses.push(...ipv6Result.value)

    if (allAddresses.length === 0) {
      logger.warn({ hostname: cleanHostname }, "DNS resolution returned no records")
      return refused("Unable to validate URL - no DNS records found.", true)
    }
    if (allAddresses.some(isPrivateOrReservedIP)) {
      return refused("URL resolves to a private or reserved IP address.")
    }
  } catch (err) {
    logger.warn({ hostname: cleanHostname, error: err }, "DNS resolution failed, blocking request")
    return refused("Unable to validate URL - DNS resolution failed.", true)
  }
  return null
}

export type GuardedResponse = { response: Response; url: string } | { error: string; refusal: UrlRefusal | null }

/**
 * Fetches a URL only after `validateUrlWithDns` passes it, and follows each redirect only after the same check
 * passes its target, so a refused address is never requested. `component` names the caller in the User-Agent.
 */
export async function fetchWithRedirectValidation(
  url: string,
  options: { signal: AbortSignal; accept: string; component: string },
  redirectCount = 0
): Promise<GuardedResponse> {
  if (redirectCount > MAX_REDIRECTS) {
    return { error: `Too many redirects (max ${MAX_REDIRECTS})`, refusal: null }
  }
  const refusal = await validateUrlWithDns(url)
  if (refusal) {
    return { error: redirectCount === 0 ? refusal.reason : `Redirect blocked: ${refusal.reason}`, refusal }
  }

  const response = await fetch(url, {
    signal: options.signal,
    headers: {
      // Resolved per request, so a redirect into Reddit gets its crawler token too.
      "User-Agent": resolveFetchUserAgent(options.component, url),
      Accept: options.accept,
    },
    redirect: "manual",
  })

  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location")
    await response.body?.cancel()
    if (!location) {
      return { error: `Redirect response missing Location header`, refusal: null }
    }
    return fetchWithRedirectValidation(new URL(location, url).toString(), options, redirectCount + 1)
  }

  return { response, url }
}

/** At most `maxBytes` of the body; `truncated` when there was more. Stops reading once past the cap. */
export async function readBytesUpTo(
  response: Response,
  maxBytes: number
): Promise<{ bytes: Buffer; truncated: boolean }> {
  const reader = response.body?.getReader()
  if (!reader) return { bytes: Buffer.alloc(0), truncated: false }
  const chunks: Uint8Array[] = []
  let total = 0
  while (total <= maxBytes) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.byteLength
  }
  await reader.cancel()
  return { bytes: Buffer.concat(chunks).subarray(0, maxBytes), truncated: total > maxBytes }
}

export async function readTextUpTo(response: Response, maxBytes: number): Promise<string> {
  const { bytes } = await readBytesUpTo(response, maxBytes)
  return new TextDecoder().decode(bytes)
}

/**
 * What a guarded read came back with. `refused`: the guard would not request the URL or one of its redirects.
 * `failed`: a non-success status, or a redirect chain that could not be followed (`status` null).
 */
export type GuardedRead =
  | { kind: "ok"; bytes: Buffer; url: string }
  | { kind: "refused" }
  | { kind: "too_large" }
  | { kind: "failed"; status: number | null }

/** Throws on network errors, timeouts and hosts that do not resolve, all of which may pass on a retry. */
export type GuardedReader = (
  url: string,
  options: { accept: string; maxBytes: number; timeoutMs: number }
) => Promise<GuardedRead>

/** A whole-body reader for untrusted URLs, built on the same guard as `fetchWithRedirectValidation`. */
export function createGuardedReader(component: string): GuardedReader {
  return async (url, { accept, maxBytes, timeoutMs }) => {
    const { signal, cleanup } = composeAbortSignal({ timeoutMs, timeoutReason: `${component} timeout` })
    try {
      const result = await fetchWithRedirectValidation(url, { signal, accept, component })
      if ("error" in result) {
        if (!result.refusal) return { kind: "failed", status: null }
        if (result.refusal.unresolved) throw new Error(result.refusal.reason)
        return { kind: "refused" }
      }
      const { response } = result
      if (!response.ok) {
        await response.body?.cancel()
        return { kind: "failed", status: response.status }
      }
      const declared = Number(response.headers.get("content-length"))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel()
        return { kind: "too_large" }
      }
      const { bytes, truncated } = await readBytesUpTo(response, maxBytes)
      if (truncated) return { kind: "too_large" }
      return { kind: "ok", bytes, url: result.url }
    } finally {
      cleanup()
    }
  }
}
