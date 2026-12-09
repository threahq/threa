import { describe, expect, test, beforeEach, afterEach } from "bun:test"
import { RealtimeElevenLabsStrategy } from "./realtime-elevenlabs"
import type { TranscriptionDelta, TranscriptionError } from "./strategy"

type Listener = (event: unknown) => void

let lastSocket: FakeWebSocket | null = null

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = FakeWebSocket.CONNECTING
  readonly sent: string[] = []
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

  send(data: string): void {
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
  const strategy = new RealtimeElevenLabsStrategy({ apiKey: "secret-key" })
  const openPromise = strategy.open({ model: "elevenlabs:scribe-v2-realtime" })
  // The socket is constructed synchronously inside open(); flush microtasks so
  // the listeners are attached, then simulate the upstream accepting the socket.
  await Promise.resolve()
  lastSocket!.simulateOpen()
  return { session: await openPromise, socket: lastSocket! }
}

describe("RealtimeElevenLabsStrategy connect", () => {
  test("connects with the model_id param and xi-api-key header", async () => {
    const { socket } = await openSession()
    expect(socket.url).toContain("model_id=scribe_v2_realtime")
    expect(socket.options).toMatchObject({ headers: { "xi-api-key": "secret-key" } })
  })

  test("should connect with commit_strategy=vad when a session opens", async () => {
    const { socket } = await openSession()
    expect(new URLSearchParams(socket.url.split("?")[1]).get("commit_strategy")).toBe("vad")
  })

  test("drops keyterms over the 20-char realtime limit instead of truncating them", async () => {
    const strategy = new RealtimeElevenLabsStrategy({ apiKey: "k" })
    const tooLong = "x".repeat(21)
    const p = strategy.open({ model: "elevenlabs:scribe-v2-realtime", vocabulary: ["Threa", tooLong] })
    await Promise.resolve()
    lastSocket!.simulateOpen()
    await p
    const params = new URLSearchParams(lastSocket!.url.split("?")[1])
    // A truncated word would bias toward a wrong spelling, so it is skipped entirely.
    expect(params.getAll("keyterms")).toEqual(["Threa"])
  })

  test("caps keyterms at the 50-term realtime limit", async () => {
    const strategy = new RealtimeElevenLabsStrategy({ apiKey: "k" })
    const many = Array.from({ length: 60 }, (_, i) => `term${i}`)
    const p = strategy.open({ model: "elevenlabs:scribe-v2-realtime", vocabulary: many })
    await Promise.resolve()
    lastSocket!.simulateOpen()
    await p
    const params = new URLSearchParams(lastSocket!.url.split("?")[1])
    expect(params.getAll("keyterms")).toHaveLength(50)
  })
})

describe("RealtimeElevenLabsStrategy audio + transcripts", () => {
  test("flush waits for post-commit quiet so an in-flight final cannot hide the terminal transcript", async () => {
    const { session, socket } = await openSession()
    const deltas: TranscriptionDelta[] = []
    session.onDelta((delta) => deltas.push(delta))
    const flushed = session.flush()
    const msg = JSON.parse(socket.sent.at(-1)!)
    expect(msg).toMatchObject({ message_type: "input_audio_chunk", commit: true, audio_base_64: "" })

    let resolved = false
    void flushed.then(() => {
      resolved = true
    })
    socket.dispatch("message", { data: JSON.stringify({ message_type: "committed_transcript", text: "prior" }) })
    await Promise.resolve()
    expect(resolved).toBe(false)
    socket.dispatch("message", { data: JSON.stringify({ message_type: "committed_transcript", text: "tail" }) })
    await flushed
    expect(deltas).toEqual([
      { text: "prior", isFinal: true },
      { text: "tail", isFinal: true },
    ])
  })

  test("partial_transcript emits an interim delta, committed_transcript a final one", async () => {
    const { session, socket } = await openSession()
    const deltas: TranscriptionDelta[] = []
    session.onDelta((d) => deltas.push(d))

    socket.dispatch("message", { data: JSON.stringify({ message_type: "partial_transcript", text: "hel" }) })
    socket.dispatch("message", { data: JSON.stringify({ message_type: "committed_transcript", text: "hello" }) })

    expect(deltas).toEqual([
      { text: "hel", isFinal: false },
      { text: "hello", isFinal: true },
    ])
  })

  test("an unsolicited close after open surfaces an UPSTREAM_CLOSED error", async () => {
    const { session, socket } = await openSession()
    const errors: TranscriptionError[] = []
    session.onError((e) => errors.push(e))

    socket.dispatch("close", { code: 1006 })

    expect(errors).toEqual([{ code: "UPSTREAM_CLOSED", message: "ElevenLabs realtime closed (code 1006)" }])
  })
})
