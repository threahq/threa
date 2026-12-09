import { readFileSync } from "fs"
import { join } from "path"
import * as yaml from "yaml"

export type InputModality = "text" | "image" | "audio"

export type OutputModality = "text" | "embedding"

export type StreamingCapability = "realtime"

export interface ModelCapabilities {
  name: string
  inputModalities: InputModality[]
  outputModalities: OutputModality[]
  streaming?: StreamingCapability
  audioPricePerHour?: number
  singleRegion?: boolean
}

interface ModelsYaml {
  models: Record<string, ModelCapabilities>
}

export interface ModelRegistry {
  getCapabilities(modelId: string): ModelCapabilities | undefined

  supportsVision(modelId: string): boolean

  supportsInputModality(modelId: string, modality: InputModality): boolean

  supportsOutputModality(modelId: string, modality: OutputModality): boolean

  supportsAudioInput(modelId: string): boolean

  getAudioPricePerHour(modelId: string): number | undefined

  isChatModel(modelId: string): boolean

  isSingleRegion(modelId: string): boolean

  getModelIds(): string[]
}

export function createModelRegistry(): ModelRegistry {
  const yamlPath = join(__dirname, "models.yaml")
  const content = readFileSync(yamlPath, "utf-8")
  const parsed = yaml.parse(content) as ModelsYaml

  const models = new Map<string, ModelCapabilities>()
  for (const [modelId, capabilities] of Object.entries(parsed.models)) {
    models.set(modelId, capabilities)
  }

  return {
    getCapabilities(modelId: string): ModelCapabilities | undefined {
      return models.get(modelId)
    },

    supportsVision(modelId: string): boolean {
      const caps = models.get(modelId)
      return caps?.inputModalities.includes("image") ?? false
    },

    supportsInputModality(modelId: string, modality: InputModality): boolean {
      const caps = models.get(modelId)
      return caps?.inputModalities.includes(modality) ?? false
    },

    supportsOutputModality(modelId: string, modality: OutputModality): boolean {
      const caps = models.get(modelId)
      return caps?.outputModalities.includes(modality) ?? false
    },

    supportsAudioInput(modelId: string): boolean {
      const caps = models.get(modelId)
      return caps?.inputModalities.includes("audio") ?? false
    },

    getAudioPricePerHour(modelId: string): number | undefined {
      return models.get(modelId)?.audioPricePerHour
    },

    isChatModel(modelId: string): boolean {
      const caps = models.get(modelId)
      if (!caps) return false
      return (
        caps.inputModalities.includes("text") && caps.outputModalities.includes("text") && caps.streaming === undefined
      )
    },

    isSingleRegion(modelId: string): boolean {
      return models.get(modelId)?.singleRegion === true
    },

    getModelIds(): string[] {
      return Array.from(models.keys())
    },
  }
}
