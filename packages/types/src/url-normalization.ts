export const BLOCKED_IP_PATTERNS: readonly RegExp[] = [
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?::\]?$/,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd/i,
  /^\[?::ffff:/i,
]

export const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
])

export const TRACKING_PARAMS: readonly string[] = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "source",
]

export const LINK_FAVICON_HOST_MAX_LENGTH = 255

export function linkFaviconHost(url: string): string | null {
  try {
    const { protocol, host } = new URL(url)
    if (protocol !== "http:" && protocol !== "https:") return null
    if (!host || host.length > LINK_FAVICON_HOST_MAX_LENGTH || /^\.+$/.test(host)) return null
    return host
  } catch {
    return null
  }
}
