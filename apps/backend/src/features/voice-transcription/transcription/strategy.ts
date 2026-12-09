import type { ModelRegistry } from "@threahq/agent-runtime"
import { logger } from "../../../lib/logger"
import { parseModelProvider } from "../config"
import { RealtimeDeepgramStrategy } from "./realtime-deepgram"
import { RealtimeElevenLabsStrategy } from "./realtime-elevenlabs"

export interface TranscriptionDelta {
  text: string
  isFinal: boolean
}

export interface TranscriptionError {
  code: string
  message: string
}

export interface TranscriptionResult {
  totalAudioMs: number
  costUsd?: number
}

export interface TranscriptionSession {
  pushAudio(frame: Buffer): void
  flush(): Promise<void>
  onDelta(cb: (delta: TranscriptionDelta) => void): void
  onError(cb: (e: TranscriptionError) => void): void
  close(): Promise<TranscriptionResult>
}

export interface TranscriptionOpenOptions {
  model: string
  language?: string
  vocabulary?: string[]
}

export interface TranscriptionStrategy {
  readonly provider: string
  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession>
}

export interface TranscriptionFactoryConfig {
  elevenlabs?: { apiKey: string }
  deepgram?: { apiKey: string }
  modelRegistry: ModelRegistry
}

export interface Transcription {
  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession>
}

export function createTranscription(config: TranscriptionFactoryConfig): Transcription {
  const { modelRegistry } = config

  const strategies = new Map<string, TranscriptionStrategy>()
  if (config.elevenlabs) {
    strategies.set("elevenlabs", new RealtimeElevenLabsStrategy({ apiKey: config.elevenlabs.apiKey }))
  }
  if (config.deepgram) {
    strategies.set("deepgram", new RealtimeDeepgramStrategy({ apiKey: config.deepgram.apiKey }))
  }

  return {
    async open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
      if (!modelRegistry.supportsAudioInput(opts.model)) {
        throw new Error(`Model does not support audio input: ${opts.model}`)
      }
      const provider = parseModelProvider(opts.model)
      if (!provider) {
        throw new Error(`Voice model must include a provider prefix: ${opts.model}`)
      }
      const strategy = strategies.get(provider)
      if (!strategy) {
        throw new Error(`No transcription strategy available for provider: ${provider}`)
      }
      logger.debug({ model: opts.model, provider }, "Opening upstream transcription session")
      return strategy.open(opts)
    },
  }
}
