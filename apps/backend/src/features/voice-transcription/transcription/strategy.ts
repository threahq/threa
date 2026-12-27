import type { ModelRegistry } from "@threahq/agent-runtime"
import { logger } from "../../../lib/logger"
import { resolveVoiceRoute } from "../config"
import { RealtimeAssemblyAiStrategy } from "./realtime-assemblyai"
import { RealtimeDeepgramStrategy } from "./realtime-deepgram"
import { RealtimeElevenLabsStrategy } from "./realtime-elevenlabs"
import { RealtimeSonioxStrategy } from "./realtime-soniox"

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
  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession>
}

export interface TranscriptionFactoryConfig {
  elevenlabs?: { apiKey: string }
  deepgram?: { apiKey: string }
  assemblyai?: { apiKey: string }
  soniox?: { apiKey: string }
  modelRegistry: ModelRegistry
}

export interface Transcription {
  open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession>
}

export function createTranscription(config: TranscriptionFactoryConfig): Transcription {
  const { modelRegistry } = config

  const strategies = new Map<string, TranscriptionStrategy>()
  if (config.elevenlabs) strategies.set("elevenlabs", new RealtimeElevenLabsStrategy(config.elevenlabs))
  if (config.deepgram) strategies.set("deepgram", new RealtimeDeepgramStrategy(config.deepgram))
  if (config.assemblyai) strategies.set("assemblyai", new RealtimeAssemblyAiStrategy(config.assemblyai))
  if (config.soniox) strategies.set("soniox", new RealtimeSonioxStrategy(config.soniox))

  return {
    async open(opts: TranscriptionOpenOptions): Promise<TranscriptionSession> {
      const route = resolveVoiceRoute(modelRegistry, opts.model)
      if (!route) {
        throw new Error(`Model does not support audio input: ${opts.model}`)
      }
      const strategy = strategies.get(route.provider)
      if (!strategy) {
        throw new Error(`No transcription strategy available for provider: ${route.provider}`)
      }
      logger.debug({ model: opts.model, provider: route.provider }, "Opening upstream transcription session")
      return strategy.open({ ...opts, model: route.providerModelId })
    },
  }
}
