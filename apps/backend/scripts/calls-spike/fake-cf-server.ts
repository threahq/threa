export interface FakeCfRequest {
  method: string
  path: string
  sessionId: string | null
  body: unknown
  at: number
}

export interface FakeCfServer {
  url: string
  port: number
  log: () => FakeCfRequest[]
  closeCalls: () => FakeCfRequest[]
  reset: () => void
  stop: () => void
}

let sessionCounter = 0

export interface FakeCfOptions {
  negotiationless?: boolean
}

export function startFakeCfServer(port = 0, options: FakeCfOptions = {}): FakeCfServer {
  const requests: FakeCfRequest[] = []
  const negotiationless = options.negotiationless === true

  const server = Bun.serve({
    port,
    async fetch(req) {
      const url = new URL(req.url)
      if (req.method === "GET" && url.pathname === "/healthz") {
        return new Response("ok", { status: 200 })
      }
      const parts = url.pathname.split("/").filter(Boolean)
      const sessionsIdx = parts.indexOf("sessions")
      const sessionSeg = sessionsIdx >= 0 ? parts[sessionsIdx + 1] : null
      const sessionId = sessionSeg && sessionSeg !== "new" ? decodeURIComponent(sessionSeg) : null
      let body: unknown = null
      try {
        body = await req.json()
      } catch {
        body = null
      }
      requests.push({ method: req.method, path: url.pathname, sessionId, body, at: Date.now() })

      const tail = parts.slice(sessionsIdx + 1)

      if (req.method === "POST" && sessionSeg === "new") {
        sessionCounter += 1
        return Response.json({
          sessionId: `fakesess_${sessionCounter}_${Math.random().toString(36).slice(2, 8)}`,
          ...(negotiationless ? {} : { sessionDescription: { type: "offer", sdp: "v=0\r\n// fake-cf offer\r\n" } }),
        })
      }
      if (req.method === "POST" && tail[tail.length - 1] === "new" && tail.includes("tracks")) {
        const reqTracks = (body as { tracks?: Array<Record<string, unknown>> })?.tracks ?? []
        return Response.json({
          requiresImmediateRenegotiation: false,
          tracks: reqTracks.map((t) => ({ ...t })),
          ...(negotiationless ? {} : { sessionDescription: { type: "answer", sdp: "v=0\r\n// fake-cf answer\r\n" } }),
        })
      }
      if (req.method === "PUT" && tail[tail.length - 1] === "renegotiate") {
        return Response.json(
          negotiationless ? {} : { sessionDescription: { type: "answer", sdp: "v=0\r\n// fake-cf reneg\r\n" } }
        )
      }
      if (req.method === "PUT" && tail[tail.length - 1] === "close") {
        return Response.json({ tracks: [] })
      }
      if (req.method === "GET" && sessionId && tail.length === 1) {
        return Response.json({ tracks: [{ location: "local", mid: "0" }] })
      }

      return Response.json({ errorCode: "NOT_FOUND", errorDescription: "fake-cf: unhandled route" }, { status: 404 })
    },
  })

  const isClose = (r: FakeCfRequest): boolean => {
    if (r.method !== "PUT" || !r.path.endsWith("/tracks/close")) return false
    const b = r.body as { tracks?: unknown[]; force?: boolean } | null
    return !!b && b.force === true
  }

  const boundPort = server.port ?? port
  return {
    url: `http://localhost:${boundPort}`,
    port: boundPort,
    log: () => [...requests],
    closeCalls: () => requests.filter(isClose),
    reset: () => {
      requests.length = 0
    },
    stop: () => server.stop(true),
  }
}
