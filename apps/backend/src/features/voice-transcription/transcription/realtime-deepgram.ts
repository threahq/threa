import { voiceConfig } from "../config"
import { openRealtimeSession, type RealtimeProtocol } from "./realtime-session"
import type { TranscriptionStrategy, TranscriptionSession, TranscriptionOpenOptions } from "./strategy"

const REALTIME_URL = "wss://api.deepgram.com/v1/listen"

export class RealtimeDeepgramStrategy implements TranscriptionStrategy {
  constructor(private readonly config: { apiKey: string }) {}

  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    return openRealtimeSession(deepgramProtocol(this.config.apiKey, opts))
  }
}

function deepgramProtocol(apiKey: string, opts: TranscriptionOpenOptions): RealtimeProtocol {
  const params = new URLSearchParams({
    encoding: "linear16",
    sample_rate: String(voiceConfig.sampleRateHz),
    channels: "1",
    model: opts.model,
    interim_results: "true",
    endpointing: "300",
    language: opts.language || "multi",
  })
  for (const term of opts.vocabulary ?? []) {
    const keyterm = term.trim()
    if (keyterm) params.append("keyterm", keyterm)
  }

  return {
    provider: "deepgram",
    label: "Deepgram",
    url: `${REALTIME_URL}?${params.toString()}`,
    headers: { Authorization: `Token ${apiKey}` },
    flushMessages: [JSON.stringify({ type: "CloseStream" })],
    encodeAudio: (frame) => new Uint8Array(frame),
    handleMessage(raw, events) {
      const message = raw as {
        type?: string
        is_final?: boolean
        channel?: { alternatives?: Array<{ transcript?: string }> }
        error?: string
        message?: string
      }
      switch (message.type) {
        case "Results": {
          const text = message.channel?.alternatives?.[0]?.transcript
          if (text) events.delta({ text, isFinal: message.is_final === true })
          return
        }
        case "Metadata":
          events.streamEnded()
          return
        case "Error":
          events.inputError(message.error ?? message.message)
          return
      }
    },
  }
}
