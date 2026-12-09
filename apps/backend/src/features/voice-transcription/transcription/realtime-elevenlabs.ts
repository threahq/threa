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

export interface ElevenLabsStrategyConfig {
  apiKey: string
}

const REALTIME_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
const SAMPLE_RATE_HZ = voiceConfig.sampleRateHz
const MAX_KEYTERMS = 50
const MAX_KEYTERM_LENGTH = 20
const BYTES_PER_MS = (SAMPLE_RATE_HZ * 2) / 1000
const FLUSH_FINAL_WAIT_MS = VOICE_PROVIDER_FLUSH_WAIT_MS
const FLUSH_FINAL_QUIET_MS = 100

function toUpstreamModelId(model: string): string {
  const colon = model.indexOf(":")
  const suffix = colon === -1 ? model : model.slice(colon + 1)
  return suffix.replace(/-/g, "_")
}

export class RealtimeElevenLabsStrategy implements TranscriptionStrategy {
  readonly provider = "elevenlabs"
  private readonly apiKey: string

  constructor(config: ElevenLabsStrategyConfig) {
    this.apiKey = config.apiKey
  }

  async open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    const session = new ElevenLabsSession(this.apiKey, opts)
    await session.connect()
    return session
  }
}

class ElevenLabsSession implements TranscriptionSession {
  private readonly deltaCallbacks: Array<(delta: TranscriptionDelta) => void> = []
  private readonly errorCallbacks: Array<(e: TranscriptionError) => void> = []
  private ws: WebSocket | null = null
  private totalAudioMs = 0
  private chunksSent = 0
  private openedAt = 0
  private closed = false
  private pendingFlush: (() => void) | null = null
  private flushQuietTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly apiKey: string,
    private readonly opts: TranscriptionOpenOptions
  ) {}

  connect(): Promise<void> {
    const params = new URLSearchParams({ model_id: toUpstreamModelId(this.opts.model) })
    if (this.opts.language) params.set("language_code", this.opts.language)
    params.set("commit_strategy", "vad")
    let keytermCount = 0
    for (const term of this.opts.vocabulary ?? []) {
      const keyterm = term.trim()
      if (!keyterm || keyterm.length > MAX_KEYTERM_LENGTH) continue
      params.append("keyterms", keyterm)
      if (++keytermCount >= MAX_KEYTERMS) break
    }
    const url = `${REALTIME_URL}?${params.toString()}`

    const ws = new WebSocket(url, { headers: { "xi-api-key": this.apiKey } } as never)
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
          reject(new Error("ElevenLabs realtime connection failed"))
          return
        }
        this.emitError({ code: "UPSTREAM_ERROR", message: "ElevenLabs realtime socket error" })
      })

      ws.addEventListener("close", (event) => {
        if (!settled) {
          settled = true
          reject(new Error(`ElevenLabs realtime closed before open (code ${event.code})`))
          return
        }
        logger.info(
          {
            provider: "elevenlabs",
            code: event.code,
            reason: event.reason || null,
            wasClean: event.wasClean,
            initiatedByUs: this.closed,
            chunksSent: this.chunksSent,
            totalAudioMs: Math.round(this.totalAudioMs),
            connectedMs: this.openedAt ? Date.now() - this.openedAt : null,
          },
          "ElevenLabs realtime socket closed"
        )
        if (!this.closed) {
          this.emitError({ code: "UPSTREAM_CLOSED", message: `ElevenLabs realtime closed (code ${event.code})` })
        }
      })

      ws.addEventListener("message", (event) => this.handleMessage(event.data))
    })
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== "string") return
    let data: { message_type?: string; text?: string; error?: string; message?: string }
    try {
      data = JSON.parse(raw)
    } catch {
      logger.warn({ provider: "elevenlabs" }, "Failed to parse realtime transcript message")
      return
    }

    switch (data.message_type) {
      case "session_started":
        return
      case "partial_transcript":
        if (data.text) this.emitDelta({ text: data.text, isFinal: false })
        return
      case "committed_transcript":
      case "committed_transcript_with_timestamps":
        if (data.text) this.emitDelta({ text: data.text, isFinal: true })
        this.schedulePendingFlushResolution()
        return
      case "input_error":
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
    this.ws.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: frame.toString("base64"),
        commit: false,
        sample_rate: SAMPLE_RATE_HZ,
      })
    )
  }

  async flush(): Promise<void> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: "",
        commit: true,
        sample_rate: SAMPLE_RATE_HZ,
      })
    )
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.resolvePendingFlush(), FLUSH_FINAL_WAIT_MS)
      this.pendingFlush = () => {
        clearTimeout(timer)
        if (this.flushQuietTimer) clearTimeout(this.flushQuietTimer)
        this.flushQuietTimer = null
        this.pendingFlush = null
        resolve()
      }
    })
  }

  private schedulePendingFlushResolution(): void {
    if (!this.pendingFlush) return
    if (this.flushQuietTimer) clearTimeout(this.flushQuietTimer)
    this.flushQuietTimer = setTimeout(() => this.resolvePendingFlush(), FLUSH_FINAL_QUIET_MS)
  }

  private resolvePendingFlush(): void {
    this.pendingFlush?.()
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
