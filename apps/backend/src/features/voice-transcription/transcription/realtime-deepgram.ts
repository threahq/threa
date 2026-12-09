import { logger } from "../../../lib/logger"
import { VOICE_PROVIDER_FLUSH_WAIT_MS } from "@threahq/types"
import { voiceConfig } from "../config"
import type {
  TranscriptionStrategy,
  TranscriptionSession,
  TranscriptionOpenOptions,
  TranscriptionDelta,
  TranscriptionError,
  TranscriptionResult,
} from "./strategy"

export interface DeepgramStrategyConfig {
  apiKey: string
}

const REALTIME_URL = "wss://api.deepgram.com/v1/listen"
const SAMPLE_RATE_HZ = voiceConfig.sampleRateHz
const BYTES_PER_MS = (SAMPLE_RATE_HZ * 2) / 1000

function toUpstreamModelId(model: string): string {
  const colon = model.indexOf(":")
  return colon === -1 ? model : model.slice(colon + 1)
}

export class RealtimeDeepgramStrategy implements TranscriptionStrategy {
  readonly provider = "deepgram"
  private readonly apiKey: string

  constructor(config: DeepgramStrategyConfig) {
    this.apiKey = config.apiKey
  }

  async open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    const session = new DeepgramSession(this.apiKey, opts)
    await session.connect()
    return session
  }
}

const FLUSH_FINAL_WAIT_MS = VOICE_PROVIDER_FLUSH_WAIT_MS

class DeepgramSession implements TranscriptionSession {
  private readonly deltaCallbacks: Array<(delta: TranscriptionDelta) => void> = []
  private readonly errorCallbacks: Array<(e: TranscriptionError) => void> = []
  private ws: WebSocket | null = null
  private totalAudioMs = 0
  private chunksSent = 0
  private openedAt = 0
  private closed = false
  private pendingFlush: (() => void) | null = null

  constructor(
    private readonly apiKey: string,
    private readonly opts: TranscriptionOpenOptions
  ) {}

  connect(): Promise<void> {
    const params = new URLSearchParams({
      encoding: "linear16",
      sample_rate: String(SAMPLE_RATE_HZ),
      channels: "1",
      model: toUpstreamModelId(this.opts.model),
      interim_results: "true",
      endpointing: "300",
    })
    if (this.opts.language) {
      params.set("language", this.opts.language)
    } else {
      params.set("language", "multi")
    }
    for (const term of this.opts.vocabulary ?? []) {
      const keyterm = term.trim()
      if (keyterm) params.append("keyterm", keyterm)
    }
    const url = `${REALTIME_URL}?${params.toString()}`

    const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` } } as never)
    this.ws = ws

    return new Promise<void>((resolve, reject) => {
      let settled = false

      ws.addEventListener("open", () => {
        if (settled) return
        settled = true
        this.openedAt = Date.now()
        resolve()
      })

      ws.addEventListener("error", () => {
        if (!settled) {
          settled = true
          reject(new Error("Deepgram realtime connection failed"))
          return
        }
        this.emitError({ code: "UPSTREAM_ERROR", message: "Deepgram realtime socket error" })
      })

      ws.addEventListener("close", (event) => {
        if (!settled) {
          settled = true
          reject(new Error(`Deepgram realtime closed before open (code ${event.code})`))
          return
        }
        logger.info(
          {
            provider: "deepgram",
            code: event.code,
            reason: event.reason || null,
            wasClean: event.wasClean,
            initiatedByUs: this.closed,
            chunksSent: this.chunksSent,
            totalAudioMs: Math.round(this.totalAudioMs),
            connectedMs: this.openedAt ? Date.now() - this.openedAt : null,
          },
          "Deepgram realtime socket closed"
        )
        if (!this.closed) {
          this.emitError({ code: "UPSTREAM_CLOSED", message: `Deepgram realtime closed (code ${event.code})` })
        }
      })

      ws.addEventListener("message", (event) => this.handleMessage(event.data))
    })
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return
    let data: {
      type?: string
      is_final?: boolean
      channel?: { alternatives?: Array<{ transcript?: string }> }
      error?: string
      message?: string
    }
    try {
      data = JSON.parse(raw)
    } catch {
      logger.warn({ provider: "deepgram" }, "Failed to parse realtime transcript message")
      return
    }

    switch (data.type) {
      case "Results": {
        const text = data.channel?.alternatives?.[0]?.transcript ?? ""
        const isFinal = data.is_final === true
        if (!text) return
        this.emitDelta({ text, isFinal })
        return
      }
      case "Metadata":
        this.resolvePendingFlush()
        return
      case "SpeechStarted":
      case "UtteranceEnd":
        return
      case "Error":
        this.emitError({ code: "INPUT_ERROR", message: data.error ?? data.message ?? "Upstream input error" })
        return
      default:
        return
    }
  }

  pushAudio(frame: Buffer): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.totalAudioMs += frame.length / BYTES_PER_MS
    this.chunksSent++
    this.ws.send(new Uint8Array(frame))
  }

  async flush(): Promise<void> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({ type: "CloseStream" }))
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingFlush = null
        resolve()
      }, FLUSH_FINAL_WAIT_MS)
      this.pendingFlush = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  private resolvePendingFlush(): void {
    if (!this.pendingFlush) return
    const cb = this.pendingFlush
    this.pendingFlush = null
    this.closed = true
    cb()
  }

  onDelta(cb: (delta: TranscriptionDelta) => void): void {
    this.deltaCallbacks.push(cb)
  }

  onError(cb: (e: TranscriptionError) => void): void {
    this.errorCallbacks.push(cb)
  }

  private emitDelta(delta: TranscriptionDelta): void {
    for (const cb of this.deltaCallbacks) cb(delta)
  }

  private emitError(e: TranscriptionError): void {
    for (const cb of this.errorCallbacks) cb(e)
  }

  async close(): Promise<TranscriptionResult> {
    this.closed = true
    this.resolvePendingFlush()
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      this.ws.close()
    }
    this.ws = null
    return { totalAudioMs: Math.round(this.totalAudioMs) }
  }
}
