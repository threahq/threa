import { afterEach, beforeEach } from "bun:test"
import type {
  TranscriptionDelta,
  TranscriptionError,
  TranscriptionOpenOptions,
  TranscriptionStrategy,
} from "./strategy"

type Listener = (event: unknown) => void

export class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static last: FakeWebSocket | null = null

  readyState = FakeWebSocket.CONNECTING
  readonly sent: Array<string | Uint8Array> = []
  private readonly listeners = new Map<string, Listener[]>()

  constructor(
    readonly url: string,
    readonly options?: unknown
  ) {
    FakeWebSocket.last = this
  }

  get params(): URLSearchParams {
    return new URL(this.url).searchParams
  }

  addEventListener(type: string, cb: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), cb])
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

  receive(message: unknown): void {
    this.dispatch("message", { data: JSON.stringify(message) })
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.dispatch("open", {})
  }
}

export function installFakeWebSocket(): void {
  const realWebSocket = globalThis.WebSocket
  beforeEach(() => {
    FakeWebSocket.last = null
    ;(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket
  })
  afterEach(() => {
    ;(globalThis as { WebSocket: unknown }).WebSocket = realWebSocket
  })
}

export async function openFakeSession(strategy: TranscriptionStrategy, opts: TranscriptionOpenOptions) {
  const opening = strategy.open(opts)
  await Promise.resolve()
  const socket = FakeWebSocket.last!
  socket.simulateOpen()
  const session = await opening
  const deltas: TranscriptionDelta[] = []
  const errors: TranscriptionError[] = []
  session.onDelta((delta) => deltas.push(delta))
  session.onError((error) => errors.push(error))
  return { session, socket, deltas, errors }
}
