/** One request the fake received: the Web API method, its form parameters and the bearer token, if any. */
export interface FakeSlackCall {
  method: string
  params: Record<string, string>
  token: string | null
  at: number
}

type Reply = (params: Record<string, string>, token: string | null) => unknown

export interface FakeSlack {
  baseUrl: string
  calls: FakeSlackCall[]
  /** Answers every call of `method` with `reply(params, token)` until replaced. */
  route: (method: string, reply: Reply) => void
  /** Answers the next call of `method` with `body` (HTTP 200 unless given), ahead of its route; first in, first out. */
  replyOnce: (method: string, body: unknown, status?: number) => void
  /** Answers the next call of `method` with HTTP 429 and `Retry-After: <seconds>`. */
  rateLimitNext: (method: string, retryAfterSeconds: number) => void
  /** Sends `X-OAuth-Scopes: <scopes>` with every answer from now on, as Slack does for the calling token; null stops. */
  grantScopes: (scopes: string | null) => void
  callsOf: (method: string) => FakeSlackCall[]
  stop: () => Promise<void>
}

/** A real HTTP server on an ephemeral port, standing in for `https://slack.com` (INV-48: no mocked client). */
export function startFakeSlack(): FakeSlack {
  const calls: FakeSlackCall[] = []
  const routes = new Map<string, Reply>()
  const queued = new Map<string, { body: unknown; status: number }[]>()
  const rateLimits = new Map<string, number[]>()
  let grantedScopes: string | null = null

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const method = new URL(request.url).pathname.replace(/^\/api\//, "")
      const params = Object.fromEntries(new URLSearchParams(await request.text()))
      const authorization = request.headers.get("authorization")
      const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null
      calls.push({ method, params, token, at: Date.now() })

      const retryAfter = rateLimits.get(method)?.shift()
      if (retryAfter !== undefined) {
        return Response.json(
          { ok: false, error: "ratelimited" },
          { status: 429, headers: { "retry-after": `${retryAfter}` } }
        )
      }
      const headers = grantedScopes === null ? undefined : { "x-oauth-scopes": grantedScopes }
      const once = queued.get(method)?.shift()
      if (once) return Response.json(once.body, { status: once.status, headers })
      const route = routes.get(method)
      if (route) return Response.json(route(params, token), { headers })
      return Response.json({ ok: false, error: "unknown_method" }, { headers })
    },
  })

  const push = <T>(map: Map<string, T[]>, method: string, value: T) => {
    const list = map.get(method) ?? []
    list.push(value)
    map.set(method, list)
  }

  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    calls,
    route: (method, reply) => routes.set(method, reply),
    replyOnce: (method, body, status = 200) => push(queued, method, { body, status }),
    rateLimitNext: (method, retryAfterSeconds) => push(rateLimits, method, retryAfterSeconds),
    grantScopes: (scopes) => {
      grantedScopes = scopes
    },
    callsOf: (method) => calls.filter((call) => call.method === method),
    stop: async () => {
      await server.stop(true)
    },
  }
}
