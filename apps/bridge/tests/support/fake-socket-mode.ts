import type { ServerWebSocket } from "bun"

export const SYNTHETIC_APP_TOKEN = "xapp-1-A0SYNTH01-synthetic-app-token"

interface Connection {
  socket: ServerWebSocket<{ index: number }>
  closed: boolean
}

export interface FakeSocketMode {
  baseUrl: string
  /** `apps.connections.open` calls made with the app-level token. */
  opens: () => number
  /** Every socket the bridge opened, oldest first, with whether it has closed. */
  connections: () => Array<{ closed: boolean }>
  /** Every `envelope_id` the bridge acknowledged, in arrival order. */
  acks: string[]
  /** Sends `frame` as JSON on the newest socket. */
  sendFrame: (frame: Record<string, unknown>) => void
  /** Sends an `events_api` envelope carrying `payload`, as Slack does. */
  sendEvent: (envelopeId: string, payload: unknown) => void
  stop: () => Promise<void>
}

/**
 * A real HTTP and WebSocket server on an ephemeral port standing in for Slack's Socket Mode
 * (/apis/events-api/using-socket-mode): `apps.connections.open` answers a `ws://` URL on this server, and each socket
 * opened on it is greeted with `hello`.
 */
export function startFakeSocketMode(): FakeSocketMode {
  let opens = 0
  const connections: Connection[] = []
  const acks: string[] = []

  const server = Bun.serve<{ index: number }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, bun) {
      const url = new URL(request.url)
      if (url.pathname === "/api/apps.connections.open") {
        if (request.headers.get("authorization") !== `Bearer ${SYNTHETIC_APP_TOKEN}`) {
          return Response.json({ ok: false, error: "invalid_auth" })
        }
        opens += 1
        return Response.json({ ok: true, url: `ws://127.0.0.1:${bun.port}/link/?ticket=synthetic-${opens}` })
      }
      if (url.pathname === "/link/" && bun.upgrade(request, { data: { index: connections.length } })) return
      return Response.json({ ok: false, error: "unknown_method" })
    },
    websocket: {
      open(socket) {
        connections[socket.data.index] = { socket, closed: false }
        socket.send(JSON.stringify({ type: "hello", num_connections: 1, connection_info: { app_id: "A0SYNTH01" } }))
      },
      message(_socket, message) {
        const { envelope_id: envelopeId } = JSON.parse(String(message)) as { envelope_id: string }
        acks.push(envelopeId)
      },
      close(socket) {
        connections[socket.data.index]!.closed = true
      },
    },
  })

  const sendFrame = (frame: Record<string, unknown>) => connections.at(-1)!.socket.send(JSON.stringify(frame))

  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    opens: () => opens,
    connections: () => connections.map((connection) => ({ closed: connection.closed })),
    acks,
    sendFrame,
    sendEvent: (envelopeId, payload) =>
      sendFrame({
        envelope_id: envelopeId,
        type: "events_api",
        accepts_response_payload: false,
        retry_attempt: 0,
        retry_reason: "",
        payload,
      }),
    stop: async () => {
      await server.stop(true)
    },
  }
}

/** Polls `condition` until it holds; throws naming `what` after `timeoutMs`. */
export async function waitUntil(what: string, condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await Bun.sleep(10)
  }
}
