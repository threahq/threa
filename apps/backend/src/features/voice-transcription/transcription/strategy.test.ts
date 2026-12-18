import { describe, expect, test } from "bun:test"
import { createModelRegistry, type ModelRegistry } from "@threahq/agent-runtime"
import { createTranscription } from "./strategy"

const registry = createModelRegistry()

function fakeRegistry(audioModels: Set<string>): ModelRegistry {
  return {
    modelIdOf: (ref: string) => registry.modelIdOf(ref),
    getRoutes: (modelId: string) => registry.getRoutes(modelId),
    supportsAudioInput: (modelId: string) => audioModels.has(modelId),
  } as unknown as ModelRegistry
}

describe("createTranscription", () => {
  test("rejects a model the registry says has no audio input", async () => {
    const transcription = createTranscription({
      elevenlabs: { apiKey: "key" },
      modelRegistry: fakeRegistry(new Set()),
    })
    await expect(transcription.open({ model: "elevenlabs/scribe-v2-realtime" })).rejects.toThrow(
      /does not support audio input/
    )
  })

  test("rejects elevenlabs when no key is configured (provider disabled)", async () => {
    const transcription = createTranscription({
      modelRegistry: fakeRegistry(new Set(["elevenlabs/scribe-v2-realtime"])),
    })
    await expect(transcription.open({ model: "elevenlabs/scribe-v2-realtime" })).rejects.toThrow(
      /No transcription strategy/
    )
  })
})
