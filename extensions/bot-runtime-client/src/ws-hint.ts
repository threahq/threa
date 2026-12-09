export interface WsHint {
  url: string
  path: string
  namespace: string
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Normalizes the router's `wsUrl` from `GET /api/workspaces/:id/config`; path defaults to `/socket.io/`, namespace to `/bot`. Undefined without a url. */
export function parseWsHint(value: unknown): WsHint | undefined {
  if (!isObject(value)) return undefined
  const url = typeof value.url === "string" ? value.url.trim() : ""
  if (!url) return undefined
  const path = typeof value.path === "string" && value.path.trim() ? value.path.trim() : "/socket.io/"
  const namespace = typeof value.namespace === "string" && value.namespace.trim() ? value.namespace.trim() : "/bot"
  return { url, path, namespace }
}

/** Appends the namespace to the pathname, preserving any query string. */
export function buildBotSocketUrl(hint: WsHint): string {
  const parsed = new URL(hint.url)
  const trimmedPath = parsed.pathname.replace(/\/$/, "")
  parsed.pathname = `${trimmedPath}${hint.namespace}`
  return parsed.toString()
}
