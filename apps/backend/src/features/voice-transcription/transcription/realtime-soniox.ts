import { voiceConfig } from "../config"
import { openRealtimeSession, type RealtimeProtocol } from "./realtime-session"
import type { TranscriptionStrategy, TranscriptionSession, TranscriptionOpenOptions } from "./strategy"

const REALTIME_URL = "wss://stt-rt.soniox.com/transcribe-websocket"
const MAX_ENDPOINT_DELAY_MS = 2_000
const ENDPOINT_TOKEN = "<end>"

export class RealtimeSonioxStrategy implements TranscriptionStrategy {
  constructor(private readonly config: { apiKey: string }) {}

  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    return openRealtimeSession(sonioxProtocol(this.config.apiKey, opts))
  }
}

function sonioxProtocol(apiKey: string, opts: TranscriptionOpenOptions): RealtimeProtocol {
  let settledText = ""
  let shownText = ""

  return {
    provider: "soniox",
    label: "Soniox",
    url: REALTIME_URL,
    headers: { Authorization: `Bearer ${apiKey}` },
    openingMessage: JSON.stringify({
      model: opts.model,
      audio_format: "pcm_s16le",
      sample_rate: voiceConfig.sampleRateHz,
      num_channels: 1,
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: MAX_ENDPOINT_DELAY_MS,
      ...(opts.language ? { language_hints: [opts.language] } : {}),
      ...(opts.vocabulary?.length ? { context: { terms: opts.vocabulary } } : {}),
    }),
    flushMessages: [""],
    encodeAudio: (frame) => new Uint8Array(frame),
    handleMessage(raw, events) {
      const message = raw as {
        tokens?: Array<{ text: string; is_final: boolean }>
        finished?: boolean
        error_code?: number
        error_type?: string
      }
      if (message.error_code !== undefined) {
        events.failed(message.error_type ?? message.error_code)
        return
      }

      const commit = () => {
        const text = settledText.trim()
        settledText = ""
        shownText = ""
        if (text) events.delta({ text, isFinal: true })
      }

      let interimText = ""
      for (const token of message.tokens ?? []) {
        if (token.text === ENDPOINT_TOKEN) commit()
        else if (token.is_final) settledText += token.text
        else interimText += token.text
      }

      if (message.finished) {
        commit()
        events.streamEnded()
        return
      }
      const text = (settledText + interimText).trim()
      if (text === shownText) return
      shownText = text
      events.delta({ text, isFinal: false })
    },
  }
}
