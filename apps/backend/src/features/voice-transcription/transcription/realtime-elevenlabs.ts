import { logger } from "../../../lib/logger"
import { voiceConfig } from "../config"
import {
  BYTES_PER_MS,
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
const SHORTEST_SPOKEN_COMMIT_MS = 100

type Seconds = number

interface TimedWord {
  text: string
  start: Seconds
  end: Seconds
}

export class RealtimeElevenLabsStrategy implements TranscriptionStrategy {
  constructor(private readonly config: { apiKey: string }) {}

  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
    return openRealtimeSession(elevenLabsProtocol(this.config.apiKey, opts))
  }
}

function textWithoutWordsMadeUpInSilence(words: TimedWord[], heardMs: number): string {
  const heard = words.filter(({ start, end }) => ((start + end) / 2) * 1000 < heardMs)
  const spokenMs = heard.length ? (heard[heard.length - 1].end - heard[0].start) * 1000 : 0
  if (spokenMs < SHORTEST_SPOKEN_COMMIT_MS) return ""
  return heard
    .map(({ text }) => text)
    .join("")
    .trim()
}

function elevenLabsProtocol(apiKey: string, opts: TranscriptionOpenOptions): RealtimeProtocol {
  const params = new URLSearchParams({
    model_id: opts.model.replace(/-/g, "_"),
    commit_strategy: "vad",
    include_timestamps: "true",
  })
  if (opts.language) params.set("language_code", opts.language)
  for (const keyterm of selectSteeringTerms(opts.vocabulary, KEYTERM_LIMITS)) params.append("keyterms", keyterm)

  const audioChunk = (audio: string, commit: boolean) =>
    JSON.stringify({
      message_type: "input_audio_chunk",
      audio_base_64: audio,
      commit,
      sample_rate: voiceConfig.sampleRateHz,
    })

  const silence = Buffer.alloc(COMMITTABLE_SILENCE_MS * BYTES_PER_MS).toString("base64")
  const commitSilence = audioChunk(silence, true)
  let heardMs = 0
  let emptyCommitsSinceAudioOrText = 0
  const interim = (text: string, events: RealtimeEvents) => events.delta({ text, isFinal: false })
  const countEmptyCommit = (events: RealtimeEvents) => {
    if (++emptyCommitsSinceAudioOrText < EMPTY_COMMITS_AT_STREAM_END) return
    interim("", events)
    events.streamEnded()
  }

  return {
    provider: "elevenlabs",
    label: "ElevenLabs",
    url: `${REALTIME_URL}?${params.toString()}`,
    headers: { "xi-api-key": apiKey },
    flushMessages: Array.from({ length: EMPTY_COMMITS_AT_STREAM_END + 1 }, () => commitSilence),
    encodeAudio(frame) {
      heardMs += frame.length / BYTES_PER_MS
      emptyCommitsSinceAudioOrText = 0
      return audioChunk(frame.toString("base64"), false)
    },
    handleMessage(raw, events) {
      const message = raw as {
        message_type?: string
        text?: string
        words?: TimedWord[] | null
        error?: string
        message?: string
      }
      switch (message.message_type) {
        case "partial_transcript":
          if (message.text) interim(message.text, events)
          return
        case "committed_transcript":
          if (message.text) interim(message.text, events)
          else countEmptyCommit(events)
          return
        case "committed_transcript_with_timestamps": {
          if (!message.text) return
          const text = message.words ? textWithoutWordsMadeUpInSilence(message.words, heardMs) : message.text
          if (text) {
            emptyCommitsSinceAudioOrText = 0
            events.delta({ text, isFinal: true })
          } else {
            interim("", events)
            countEmptyCommit(events)
          }
          return
        }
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
