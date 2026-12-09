export function requestLogLevel(statusCode: number, err?: unknown): "error" | "warn" | "info" | "silent" {
  if (statusCode >= 500 || err) return "error"
  if (statusCode === 400 || statusCode === 429) return "warn"
  if (statusCode >= 400) return "info"
  return "silent"
}

const HOOK_SECRET_SEGMENT = /(\/hooks\/[^/?#]+\/)[^/?#]+/i

export function redactHookSecret(url: string): string {
  return url.replace(HOOK_SECRET_SEGMENT, "$1[redacted]")
}

const TOKEN_QUERY_PARAM = /([?&]token=)[^&#]*/gi
const SIGN_IN_PATH = /^\/api\/auth\//i
const SIGN_IN_QUERY_PARAM = /([?&](?:state|redirect_to)=)[^&#]*/gi

function redactRequestUrl(url: string): string {
  const redacted = redactHookSecret(url).replace(TOKEN_QUERY_PARAM, "$1[redacted]")
  return SIGN_IN_PATH.test(redacted) ? redacted.replace(SIGN_IN_QUERY_PARAM, "$1[redacted]") : redacted
}

export const requestLogSerializers = {
  req(req: { id?: string; method: string; url: string; headers: Record<string, string | undefined> }) {
    return {
      id: req.id,
      method: req.method,
      url: redactRequestUrl(req.url),
      userAgent: req.headers["user-agent"],
      origin: req.headers["origin"],
    }
  },
  res(res: { statusCode: number }) {
    return { statusCode: res.statusCode }
  },
}
