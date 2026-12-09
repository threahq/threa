import type { Socket } from "socket.io-client"

export interface SyncEventSource {
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
}

type SyncEventHandler = (...args: unknown[]) => unknown

interface BufferedEvent {
  eventType: string
  payload: unknown
  syncId: bigint
}

const DEFAULT_BUFFER_LIMIT = 2_000

export class SocketEventGate implements SyncEventSource {
  private readonly handlers = new Map<string, Set<SyncEventHandler>>()
  private readonly forwarders = new Map<string, SyncEventHandler>()
  private socket: Socket | null = null
  private paused = false
  private pauseEpoch = 0
  private buffer: BufferedEvent[] = []
  private overflowWarned = false
  private disposed = false

  constructor(
    private readonly workspaceId: string,
    private readonly opts: {
      onApplied?: (syncId: string) => void
      onRecoveryRequired?: () => void
      bufferLimit?: number
    } = {}
  ) {}

  attach(socket: Socket): void {
    if (this.disposed || this.socket === socket) return
    this.detach()
    this.socket = socket
    for (const [eventType, forwarder] of this.forwarders) {
      socket.on(eventType, forwarder)
    }
  }

  detach(): void {
    if (!this.socket) return
    for (const [eventType, forwarder] of this.forwarders) {
      this.socket.off(eventType, forwarder)
    }
    this.socket = null
  }

  on(event: string, listener: SyncEventHandler): this {
    if (this.disposed) return this
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(listener)
    if (!this.forwarders.has(event)) {
      const forwarder = (...args: unknown[]) => this.handleIncoming(event, args)
      this.forwarders.set(event, forwarder)
      this.socket?.on(event, forwarder)
    }
    return this
  }

  off(event: string, listener: SyncEventHandler): this {
    const set = this.handlers.get(event)
    if (!set) return this
    set.delete(listener)
    if (set.size === 0) {
      this.handlers.delete(event)
      const forwarder = this.forwarders.get(event)
      if (forwarder) {
        this.forwarders.delete(event)
        this.socket?.off(event, forwarder)
      }
    }
    return this
  }

  hasBuffered(): boolean {
    return this.buffer.length > 0
  }

  isPaused(): boolean {
    return this.paused
  }

  pause(): void {
    if (this.disposed) return
    this.paused = true
    this.pauseEpoch += 1
  }

  async resume(applyIf: (eventType: string, syncId: bigint, payload: unknown) => boolean): Promise<void> {
    const epoch = this.pauseEpoch
    while (this.buffer.length > 0) {
      if (this.disposed) return
      const batch = this.buffer
      this.buffer = []
      batch.sort((a, b) => {
        if (a.syncId < b.syncId) return -1
        if (a.syncId > b.syncId) return 1
        return 0
      })
      for (let i = 0; i < batch.length; i++) {
        if (this.disposed) return
        if (this.pauseEpoch !== epoch) {
          this.buffer = [...batch.slice(i), ...this.buffer]
          return
        }
        const event = batch[i]
        if (!applyIf(event.eventType, event.syncId, event.payload)) continue
        try {
          await this.dispatch(event.eventType, event.payload)
        } catch (error) {
          console.error("Sync buffered handler failed", {
            eventType: event.eventType,
            syncId: event.syncId.toString(),
            error,
          })
          this.retainForRecovery(batch.slice(i))
          return
        }
        this.opts.onApplied?.(event.syncId.toString())
      }
    }
    if (this.pauseEpoch !== epoch) return
    this.paused = false
    this.overflowWarned = false
  }

  async dispatch(eventType: string, payload: unknown): Promise<void> {
    const set = this.handlers.get(eventType)
    if (!set || set.size === 0) return
    const snapshot = Array.from(set)
    const results = await Promise.allSettled(snapshot.map(async (handler) => handler(payload)))
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} of ${snapshot.length} handlers failed for ${eventType}`)
    }
  }

  dispose(): void {
    this.disposed = true
    this.detach()
    this.buffer = []
    this.handlers.clear()
    this.forwarders.clear()
  }

  private handleIncoming(eventType: string, args: unknown[]): void {
    if (this.disposed) return
    const payload = args[0] as { workspaceId?: unknown; syncId?: unknown } | undefined

    if (this.paused && payload && payload.workspaceId === this.workspaceId && typeof payload.syncId === "string") {
      const syncId = parseBufferSyncId(payload.syncId)
      if (syncId !== null) {
        if (this.buffer.length < (this.opts.bufferLimit ?? DEFAULT_BUFFER_LIMIT)) {
          this.buffer.push({ eventType, payload, syncId })
          return
        }
        this.buffer = []
        if (!this.overflowWarned) {
          this.overflowWarned = true
          console.warn("Sync gate buffer overflow; forcing an authoritative snapshot", {
            workspaceId: this.workspaceId,
          })
        }
        this.opts.onRecoveryRequired?.()
        return
      }
    }

    const applied = payload && payload.workspaceId === this.workspaceId && typeof payload.syncId === "string"
    this.dispatch(eventType, args[0]).then(
      () => {
        if (applied) this.opts.onApplied?.(payload.syncId as string)
      },
      (error: unknown) => {
        console.error("Sync live handler failed", { eventType, error })
      }
    )
  }

  private retainForRecovery(events: BufferedEvent[]): void {
    const limit = this.opts.bufferLimit ?? DEFAULT_BUFFER_LIMIT
    this.buffer = [...events, ...this.buffer].slice(0, limit)
    this.opts.onRecoveryRequired?.()
  }
}

function parseBufferSyncId(value: string): bigint | null {
  try {
    return BigInt(value)
  } catch {
    return null
  }
}
