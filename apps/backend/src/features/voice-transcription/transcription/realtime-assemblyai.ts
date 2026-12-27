import { voiceConfig } from "../config"
import { openRealtimeSession, selectSteeringTerms, type RealtimeProtocol } from "./realtime-session"
import type { TranscriptionStrategy, TranscriptionSession, TranscriptionOpenOptions } from "./strategy"

const REALTIME_URL = "wss://streaming.assemblyai.com/v3/ws"
const KEYTERM_LIMITS = { maxTerms: 100, maxLength: 50 }
const FLUSH_FINAL_QUIET_MS = 300

export class RealtimeAssemblyAiStrategy implements TranscriptionStrategy {
  constructor(private readonly config: { apiKey: string }) {}

  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    return openRealtimeSession(assemblyAiProtocol(this.config.apiKey, opts))
  }
}

function assemblyAiProtocol(apiKey: string, opts: TranscriptionOpenOptions): RealtimeProtocol {
  const params = new URLSearchParams({
    sample_rate: String(voiceConfig.sampleRateHz),
    encoding: "pcm_s16le",
    speech_model: opts.model,
  })
  if (opts.language) params.set("language_codes", JSON.stringify([opts.language]))
  const keyterms = selectSteeringTerms(opts.vocabulary, KEYTERM_LIMITS)
  if (keyterms.length) params.set("keyterms_prompt", JSON.stringify(keyterms))

  return {
    provider: "assemblyai",
    label: "AssemblyAI",
    url: `${REALTIME_URL}?${params.toString()}`,
    headers: { Authorization: apiKey },
    flushMessages: [JSON.stringify({ type: "Terminate" })],
    encodeAudio: (frame) => new Uint8Array(frame),
    handleMessage(raw, events) {
      const message = raw as { type?: string; transcript?: string; end_of_turn?: boolean; error_code?: number }
      switch (message.type) {
        case "Turn":
          if (message.transcript) {
            events.delta({ text: message.transcript, isFinal: message.end_of_turn === true })
            if (message.end_of_turn) events.flushSettledAfterQuiet(FLUSH_FINAL_QUIET_MS)
          }
          return
        case "Termination":
          events.streamEnded()
          return
        case "Error":
          events.failed(message.error_code)
          return
      }
    },
  }
}
