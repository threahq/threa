import { VOICE_PROVIDER_FLUSH_WAIT_MS } from "@threahq/types"
import { logger } from "../../../lib/logger"
import { voiceConfig } from "../config"
import type { TranscriptionDelta, TranscriptionError, TranscriptionResult, TranscriptionSession } from "./strategy"

export const BYTES_PER_MS = (voiceConfig.sampleRateHz * 2) / 1000
const SLOWEST_PROVIDER_SPEED = 1.25

export interface RealtimeEvents {
  delta(delta: TranscriptionDelta): void
  inputError(message: string | undefined): void
  failed(reason: string | number | undefined): void
  flushSettledAfterQuiet(quietMs: number): void
  streamEnded(): void
}

export interface RealtimeProtocol {
  readonly provider: string
  readonly label: string
  readonly url: string
  readonly headers: Record<string, string>
  readonly openingMessage?: string
  readonly flushMessages: readonly string[]
  encodeAudio(frame: Buffer): string | Uint8Array
  handleMessage(message: Record<string, unknown>, events: RealtimeEvents): void
}

export async function openRealtimeSession(protocol: RealtimeProtocol): Promise<TranscriptionSession> {
  const session = new RealtimeSession(protocol)
  await session.connect()
  return session
}

export function selectSteeringTerms(
  vocabulary: readonly string[] | undefined,
  limits: { maxTerms: number; maxLength: number }
): string[] {
  return (vocabulary ?? [])
    .map((term) => term.trim())
    .filter((term) => term && term.length <= limits.maxLength)
    .slice(0, limits.maxTerms)
}

class RealtimeSession implements TranscriptionSession {
  private readonly deltaCallbacks: Array<(delta: TranscriptionDelta) => void> = []
  private readonly errorCallbacks: Array<(e: TranscriptionError) => void> = []
  private readonly events: RealtimeEvents = {
    delta: (delta) => {
      if (!delta.isFinal) this.cancelFlushQuietTimer()
      for (const cb of this.deltaCallbacks) cb(delta)
    },
    inputError: (message) => this.emitError({ code: "INPUT_ERROR", message: message ?? "Upstream input error" }),
    failed: (reason) => {
      logger.warn({ provider: this.protocol.provider, reason }, `${this.protocol.label} realtime error`)
      this.emitError({ code: "UPSTREAM_ERROR", message: `${this.protocol.label} realtime error` })
    },
    flushSettledAfterQuiet: (quietMs) => {
      if (!this.pendingFlush) return
      this.cancelFlushQuietTimer()
      this.flushQuietTimer = setTimeout(() => this.resolvePendingFlush(), quietMs + this.catchUpMs())
    },
    streamEnded: () => {
      if (!this.pendingFlush) return
      this.closed = true
      this.resolvePendingFlush()
    },
  }
  private ws: WebSocket | null = null
  private totalAudioMs = 0
  private chunksSent = 0
  private openedAt = 0
  private closed = false
  private endRequested = false
  private pendingFlush: (() => void) | null = null
  private flushQuietTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly protocol: RealtimeProtocol) {}

  connect(): Promise<void> {
    const { provider, label, url, headers, openingMessage } = this.protocol
    const ws = new WebSocket(url, { headers } as never)
    this.ws = ws

    return new Promise<void>((resolve, reject) => {
      let settled = false

      ws.addEventListener("open", () => {
        if (settled) return
        settled = true
        this.openedAt = Date.now()
        if (openingMessage !== undefined) ws.send(openingMessage)
        resolve()
      })

      ws.addEventListener("error", () => {
        if (!settled) {
          settled = true
          reject(new Error(`${label} realtime connection failed`))
          return
        }
        this.emitError({ code: "UPSTREAM_ERROR", message: `${label} realtime socket error` })
      })

      ws.addEventListener("close", (event) => {
        if (!settled) {
          settled = true
          reject(new Error(`${label} realtime closed before open (code ${event.code})`))
          return
        }
        logger.info(
          {
            provider,
            code: event.code,
            reason: event.reason || null,
            wasClean: event.wasClean,
            initiatedByUs: this.closed,
            chunksSent: this.chunksSent,
            totalAudioMs: Math.round(this.totalAudioMs),
            connectedMs: this.openedAt ? Date.now() - this.openedAt : null,
          },
          `${label} realtime socket closed`
        )
        if (!this.closed) {
          this.emitError({ code: "UPSTREAM_CLOSED", message: `${label} realtime closed (code ${event.code})` })
        }
      })

      ws.addEventListener("message", (event) => this.handleMessage(event.data))
    })
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return
    let message: Record<string, unknown>
    try {
      message = JSON.parse(raw)
    } catch {
      logger.warn({ provider: this.protocol.provider }, "Failed to parse realtime transcript message")
      return
    }
    this.protocol.handleMessage(message, this.events)
  }

  pushAudio(frame: Buffer): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.totalAudioMs += frame.length / BYTES_PER_MS
    this.chunksSent++
    this.ws.send(this.protocol.encodeAudio(frame) as string)
  }

  async flush(): Promise<void> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.requestEnd(this.ws)
    const waitMs = VOICE_PROVIDER_FLUSH_WAIT_MS + this.catchUpMs()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.resolvePendingFlush(), waitMs)
      this.pendingFlush = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  private catchUpMs(): number {
    return Math.max(0, this.totalAudioMs / SLOWEST_PROVIDER_SPEED - (Date.now() - this.openedAt))
  }

  private requestEnd(ws: WebSocket): void {
    if (this.endRequested) return
    this.endRequested = true
    for (const message of this.protocol.flushMessages) ws.send(message)
  }

  private cancelFlushQuietTimer(): void {
    if (this.flushQuietTimer) clearTimeout(this.flushQuietTimer)
    this.flushQuietTimer = null
  }

  private resolvePendingFlush(): void {
    this.cancelFlushQuietTimer()
    const resolve = this.pendingFlush
    this.pendingFlush = null
    resolve?.()
  }

  onDelta(cb: (delta: TranscriptionDelta) => void): void {
    this.deltaCallbacks.push(cb)
  }

  onError(cb: (e: TranscriptionError) => void): void {
    this.errorCallbacks.push(cb)
  }

  private emitError(e: TranscriptionError): void {
    for (const cb of this.errorCallbacks) cb(e)
  }

  async close(): Promise<TranscriptionResult> {
    this.closed = true
    this.resolvePendingFlush()
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      if (this.ws.readyState === WebSocket.OPEN) this.requestEnd(this.ws)
      this.ws.close()
    }
    this.ws = null
    return { totalAudioMs: Math.round(this.totalAudioMs) }
  }
}
