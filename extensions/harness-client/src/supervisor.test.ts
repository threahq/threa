import { afterEach, expect, mock, spyOn, test } from "bun:test"
import * as socketIoClient from "socket.io-client"
import { BotSupervisorTransport } from "./supervisor"

interface FakeSocket {
  handlers: Record<string, (...args: unknown[]) => void>
  emitted: string[]
  connect: ReturnType<typeof mock>
  disconnect: ReturnType<typeof mock>
  removeAllListeners: ReturnType<typeof mock>
  on: (event: string, cb: (...args: unknown[]) => void) => FakeSocket
  timeout: () => { emit: (event: string, callback: (error: unknown, ack: unknown) => void) => void }
}

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  mock.restore()
})

const wsHint = () => new Response(JSON.stringify({ wsUrl: "https://ws.example.test" }))

function makeFakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    handlers: {},
    emitted: [],
    connect: mock(() => {}),
    disconnect: mock(() => {}),
    removeAllListeners: mock(() => {}),
    on(event, callback) {
      socket.handlers[event] = callback
      return socket
    },
    timeout: () => ({
      emit(event, callback) {
        socket.emitted.push(event)
        callback(null, { ok: true })
      },
    }),
  }
  return socket
}

test("supervisor subscribes without bot:hello and routes restored sessions", async () => {
  global.fetch = mock(async () => wsHint()) as unknown as typeof fetch
  const socket = makeFakeSocket()
  spyOn(socketIoClient, "io").mockReturnValue(socket as unknown as ReturnType<typeof socketIoClient.io>)
  const ready = mock(() => {})
  const restored = mock(() => {})
  const transport = new BotSupervisorTransport({
    baseUrl: "https://app.example.test",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    onReady: ready,
    onSessionRestored: restored,
  })

  await transport.connect()
  socket.handlers.connect!()
  socket.handlers["bot:session_restored"]!({
    botId: "bot_1",
    instanceId: "inst_1",
    runtimeSessionId: "sess_1",
    rootStreamId: "stream_1",
  })

  expect(socket.emitted).toEqual(["bot:supervisor:subscribe"])
  expect(ready).toHaveBeenCalledTimes(1)
  expect(restored).toHaveBeenCalledWith({
    botId: "bot_1",
    instanceId: "inst_1",
    runtimeSessionId: "sess_1",
    rootStreamId: "stream_1",
  })
  transport.disconnect()
})

const afterRedialDelay = () => new Promise((resolve) => setTimeout(resolve, 20))

function redialingTransport() {
  return new BotSupervisorTransport({
    baseUrl: "https://app.example.test",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    onReady: () => {},
    onSessionRestored: () => {},
    redialDelayMs: 1,
  })
}

test("should dial a fresh socket by itself when the socket fails to connect", async () => {
  global.fetch = mock(async () => wsHint()) as unknown as typeof fetch
  const first = makeFakeSocket()
  const second = makeFakeSocket()
  const ioSpy = spyOn(socketIoClient, "io")
    .mockReturnValueOnce(first as unknown as ReturnType<typeof socketIoClient.io>)
    .mockReturnValueOnce(second as unknown as ReturnType<typeof socketIoClient.io>)
  const transport = redialingTransport()

  await transport.connect()
  first.handlers.connect_error!(new Error("backend moved"))
  await afterRedialDelay()

  expect(first.removeAllListeners).toHaveBeenCalledTimes(1)
  expect(first.disconnect).toHaveBeenCalledTimes(1)
  expect(ioSpy).toHaveBeenCalledTimes(2)
  transport.disconnect()
})

test("should keep dialing when the socket address cannot be resolved", async () => {
  let fetches = 0
  global.fetch = mock(async () => {
    fetches += 1
    if (fetches === 1) throw new Error("fetch failed")
    return wsHint()
  }) as unknown as typeof fetch
  const socket = makeFakeSocket()
  const ioSpy = spyOn(socketIoClient, "io").mockReturnValue(socket as unknown as ReturnType<typeof socketIoClient.io>)
  const transport = redialingTransport()

  await transport.connect()
  const afterFailure = ioSpy.mock.calls.length
  await afterRedialDelay()

  expect({ afterFailure, dialed: ioSpy.mock.calls.length }).toEqual({ afterFailure: 0, dialed: 1 })
  transport.disconnect()
})

test("should not dial again once disconnected", async () => {
  global.fetch = mock(async () => wsHint()) as unknown as typeof fetch
  const first = makeFakeSocket()
  const ioSpy = spyOn(socketIoClient, "io").mockReturnValue(first as unknown as ReturnType<typeof socketIoClient.io>)
  const transport = redialingTransport()

  await transport.connect()
  first.handlers.connect_error!(new Error("timeout"))
  transport.disconnect()
  await afterRedialDelay()

  expect(ioSpy).toHaveBeenCalledTimes(1)
})

test("supervisor routes a session-targeted invocation and drops an untargeted one", async () => {
  global.fetch = mock(async () => wsHint()) as unknown as typeof fetch
  const socket = makeFakeSocket()
  spyOn(socketIoClient, "io").mockReturnValue(socket as unknown as ReturnType<typeof socketIoClient.io>)
  const available: unknown[] = []
  const transport = new BotSupervisorTransport({
    baseUrl: "https://app.example.test",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    onReady: () => {},
    onSessionRestored: () => {},
    onInvocationAvailable: (payload) => available.push(payload),
  })

  await transport.connect()
  socket.handlers["bot_invocation:available"]!({
    botId: "bot_1",
    invocationId: "binv_1",
    targetRuntimeSessionId: "sess_1",
    targetInstanceId: "inst_1",
  })
  socket.handlers["bot_invocation:available"]!({ botId: "bot_1", invocationId: "binv_2" })

  expect(available).toEqual([{ botId: "bot_1", invocationId: "binv_1", runtimeSessionId: "sess_1" }])
  transport.disconnect()
})
