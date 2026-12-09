import type { ServerWebSocket } from "bun"

export const SYNTHETIC_APP_TOKEN = "xapp-1-A0SYNTH01-synthetic-app-token"

interface Connection {
  socket: ServerWebSocket<{ index: number }>
  closed: boolean
}

export interface FakeSocketMode {
  baseUrl: string
  opens: () => number
  connections: () => Array<{ closed: boolean }>
  acks: string[]
  sendFrame: (frame: Record<string, unknown>) => void
  sendEvent: (envelopeId: string, payload: unknown) => void
  stop: () => Promise<void>
}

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

export async function waitUntil(what: string, condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await Bun.sleep(10)
  }
}
