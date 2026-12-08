import { describe, expect, test, beforeEach, afterEach } from "bun:test"
import { RealtimeDeepgramStrategy } from "./realtime-deepgram"
import type { TranscriptionDelta, TranscriptionError } from "./strategy"

type Listener = (event: unknown) => void

let lastSocket: FakeWebSocket | null = null

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = FakeWebSocket.CONNECTING
  readonly sent: Array<string | Uint8Array> = []
  readonly url: string
  readonly options: unknown
  private readonly listeners = new Map<string, Listener[]>()

  constructor(url: string, options?: unknown) {
    this.url = url
    this.options = options
    lastSocket = this
  }

  addEventListener(type: string, cb: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(cb)
    this.listeners.set(type, list)
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED
  }

  dispatch(type: string, event: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) cb(event)
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatch("open", {})
  }
}

const realWebSocket = globalThis.WebSocket

beforeEach(() => {
  lastSocket = null
  ;(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket
})

afterEach(() => {
  ;(globalThis as { WebSocket: unknown }).WebSocket = realWebSocket
})

async function openSession() {
  const strategy = new RealtimeDeepgramStrategy({ apiKey: "secret-key" })
  const openPromise = strategy.open({ model: "deepgram:nova-3" })
  await Promise.resolve()
  lastSocket!.simulateOpen()
  return { session: await openPromise, socket: lastSocket! }
}

describe("RealtimeDeepgramStrategy connect", () => {
  test("connects with the model and PCM16 params and a Token Authorization header", async () => {
    const { socket } = await openSession()
    expect(socket.url).toContain("model=nova-3")
    expect(socket.url).toContain("encoding=linear16")
    expect(socket.url).toContain("sample_rate=16000")
    expect(socket.url).toContain("channels=1")
    expect(socket.url).toContain("interim_results=true")
    expect(socket.options).toMatchObject({ headers: { Authorization: "Token secret-key" } })
  })

  test("should connect with language=multi and endpointing when no language is given", async () => {
    const { socket } = await openSession()
    const params = new URLSearchParams(socket.url.split("?")[1])
    expect({ language: params.get("language"), endpointing: params.get("endpointing") }).toEqual({
      language: "multi",
      endpointing: "300",
    })
  })

  test("appends a keyterm param per steering word (Nova-3 keyterm prompting)", async () => {
    const strategy = new RealtimeDeepgramStrategy({ apiKey: "k" })
    const p = strategy.open({ model: "deepgram:nova-3", vocabulary: ["Threa", "Ariadne", "  ", "Langfuse"] })
    await Promise.resolve()
    lastSocket!.simulateOpen()
    await p
    const params = new URLSearchParams(lastSocket!.url.split("?")[1])
    // Blank entries are dropped; each real term becomes its own keyterm param.
    expect(params.getAll("keyterm")).toEqual(["Threa", "Ariadne", "Langfuse"])
  })

  test("rejects if the socket closes before opening", async () => {
    const strategy = new RealtimeDeepgramStrategy({ apiKey: "k" })
    const p = strategy.open({ model: "deepgram:nova-3" })
    await Promise.resolve()
    lastSocket!.dispatch("close", { code: 1006 })
    await expect(p).rejects.toThrow(/closed before open/)
  })
})

describe("RealtimeDeepgramStrategy audio + transcripts", () => {
  test("flush ignores a prior final and resolves at the post-CloseStream Metadata boundary", async () => {
    const { session, socket } = await openSession()
    const deltas: TranscriptionDelta[] = []
    session.onDelta((d) => deltas.push(d))

    const flushed = session.flush()
    // flush is still awaiting the final frame after sending CloseStream.
    const msg = JSON.parse(socket.sent.at(-1) as string)
    expect(msg).toEqual({ type: "CloseStream" })

    let resolved = false
    void flushed.then(() => {
      resolved = true
    })
    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "prior final" }] },
      }),
    })
    await Promise.resolve()
    expect(resolved).toBe(false)
    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "last word" }] },
      }),
    })
    socket.dispatch("message", { data: JSON.stringify({ type: "Metadata" }) })

    await flushed
    expect(deltas).toEqual([
      { text: "prior final", isFinal: true },
      { text: "last word", isFinal: true },
    ])
  })

  test("a server-initiated close after a successful flush does NOT surface an error", async () => {
    const { session, socket } = await openSession()
    const errors: TranscriptionError[] = []
    session.onError((e) => errors.push(e))

    const flushed = session.flush()
    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "ok" }] },
      }),
    })
    socket.dispatch("message", { data: JSON.stringify({ type: "Metadata" }) })
    await flushed
    // Deepgram closes the socket itself right after the final frame. That
    // socket teardown must not look like an unsolicited upstream drop.
    socket.dispatch("close", { code: 1000 })

    expect(errors).toEqual([])
  })

  test("Results with is_final=false emits an interim delta, is_final=true a final one", async () => {
    const { session, socket } = await openSession()
    const deltas: TranscriptionDelta[] = []
    session.onDelta((d) => deltas.push(d))

    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: false,
        channel: { alternatives: [{ transcript: "hel" }] },
      }),
    })
    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "hello" }] },
      }),
    })

    expect(deltas).toEqual([
      { text: "hel", isFinal: false },
      { text: "hello", isFinal: true },
    ])
  })

  test("Results with empty transcript are ignored (keepalive frames)", async () => {
    const { session, socket } = await openSession()
    const deltas: TranscriptionDelta[] = []
    session.onDelta((d) => deltas.push(d))

    socket.dispatch("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: false,
        channel: { alternatives: [{ transcript: "" }] },
      }),
    })

    expect(deltas).toEqual([])
  })

  test("an unsolicited close after open surfaces an UPSTREAM_CLOSED error", async () => {
    const { session, socket } = await openSession()
    const errors: TranscriptionError[] = []
    session.onError((e) => errors.push(e))

    socket.dispatch("close", { code: 1006 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "Deepgram realtime closed (code 1006)" }])
  })
})
