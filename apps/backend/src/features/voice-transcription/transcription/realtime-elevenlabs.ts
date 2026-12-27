import { logger } from "../../../lib/logger"
import { voiceConfig } from "../config"
import {
  openRealtimeSession,
  selectSteeringTerms,
  type RealtimeEvents,
  type RealtimeProtocol,
} from "./realtime-session"
import type { TranscriptionStrategy, TranscriptionSession, TranscriptionOpenOptions } from "./strategy"

const REALTIME_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
const KEYTERM_LIMITS = { maxTerms: 50, maxLength: 20 }
const COMMITTABLE_SILENCE_MS = 400
const EMPTY_COMMITS_AT_STREAM_END = 3

export class RealtimeElevenLabsStrategy implements TranscriptionStrategy {
  constructor(private readonly config: { apiKey: string }) {}

  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    return openRealtimeSession(elevenLabsProtocol(this.config.apiKey, opts))
  }
}

function elevenLabsProtocol(apiKey: string, opts: TranscriptionOpenOptions): RealtimeProtocol {
  const params = new URLSearchParams({ model_id: opts.model.replace(/-/g, "_"), commit_strategy: "vad" })
  if (opts.language) params.set("language_code", opts.language)
  for (const keyterm of selectSteeringTerms(opts.vocabulary, KEYTERM_LIMITS)) params.append("keyterms", keyterm)

  const audioChunk = (audio: string, commit: boolean) =>
    JSON.stringify({
      message_type: "input_audio_chunk",
      audio_base_64: audio,
      commit,
      sample_rate: voiceConfig.sampleRateHz,
    })

  const silence = Buffer.alloc((COMMITTABLE_SILENCE_MS * voiceConfig.sampleRateHz * 2) / 1000).toString("base64")
  const commitSilence = audioChunk(silence, true)
  let consecutiveEmptyCommits = 0
  const transcribed = (text: string, isFinal: boolean, events: RealtimeEvents) => {
    consecutiveEmptyCommits = 0
    events.delta({ text, isFinal })
  }

  return {
    provider: "elevenlabs",
    label: "ElevenLabs",
    url: `${REALTIME_URL}?${params.toString()}`,
    headers: { "xi-api-key": apiKey },
    flushMessages: Array.from({ length: EMPTY_COMMITS_AT_STREAM_END + 1 }, () => commitSilence),
    encodeAudio: (frame) => audioChunk(frame.toString("base64"), false),
    handleMessage(raw, events) {
      const message = raw as { message_type?: string; text?: string; error?: string; message?: string }
      switch (message.message_type) {
        case "partial_transcript":
          if (message.text) transcribed(message.text, false, events)
          return
        case "committed_transcript":
        case "committed_transcript_with_timestamps":
          if (message.text) transcribed(message.text, true, events)
          else if (++consecutiveEmptyCommits >= EMPTY_COMMITS_AT_STREAM_END) events.streamEnded()
          return
        case "input_error":
          events.inputError(message.error ?? message.message)
          return
        case "commit_throttled":
        case "insufficient_audio_activity":
          events.streamEnded()
          return
        default:
          if (message.error) {
            logger.warn({ provider: "elevenlabs", messageType: message.message_type }, "ElevenLabs realtime error")
          }
      }
    },
  }
}
