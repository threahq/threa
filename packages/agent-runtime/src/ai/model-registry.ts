import { readFileSync } from "fs"
import { join } from "path"
import * as yaml from "yaml"
import { MODEL_TIERS, type ModelTier } from "@threahq/types"

export type InputModality = "text" | "image" | "audio"

export type OutputModality = "text" | "embedding"

export type StreamingCapability = "realtime"

const DECLARED_TIERS = MODEL_TIERS.filter((tier) => tier !== "standard")

export interface ModelCapabilities {
  name: string
  inputModalities: InputModality[]
  outputModalities: OutputModality[]
  streaming?: StreamingCapability
  audioPricePerHour?: number
  singleRegion?: boolean
  tier?: Exclude<ModelTier, "standard">
  recommended?: number
  supersededBy?: string
  routes: Record<string, string>
}

export interface ModelRoute {
  provider: string
  providerModelId: string
  route: string
}

interface ModelsYaml {
  models: Record<string, ModelCapabilities>
}

export interface ModelRegistry {
  getCapabilities(modelId: string): ModelCapabilities | undefined

  modelIdOf(ref: string): string | undefined

  getRoutes(modelId: string): ModelRoute[]

  supportsVision(modelId: string): boolean

  supportsInputModality(modelId: string, modality: InputModality): boolean

  supportsOutputModality(modelId: string, modality: OutputModality): boolean

  supportsAudioInput(modelId: string): boolean

  getAudioPricePerHour(modelId: string): number | undefined

  isChatModel(modelId: string): boolean

  isSingleRegion(modelId: string): boolean

  getModelIds(): string[]

  getTier(modelId: string): ModelTier

  getRecommendedRank(modelId: string): number | null

  getSuccessor(modelId: string): string | null

  getLab(modelId: string): string
}

export function createModelRegistry(): ModelRegistry {
  return parseModelRegistry(readFileSync(join(__dirname, "models.yaml"), "utf-8"))
}

function isChat(caps: ModelCapabilities): boolean {
  return caps.inputModalities.includes("text") && caps.outputModalities.includes("text") && caps.streaming === undefined
}

function routeIndex(models: Map<string, ModelCapabilities>): Map<string, string> {
  const owners = new Map<string, string>()
  for (const [modelId, caps] of models) {
    if (modelId.includes(":") || !modelId.includes("/")) {
      throw new Error(`models.yaml: ${modelId} must be lab/model, naming no provider`)
    }
    const routes = Object.entries(caps.routes ?? {})
    if (routes.length === 0) throw new Error(`models.yaml: ${modelId} has no routes`)
    if (caps.routes.openrouter !== undefined && caps.routes.openrouter !== modelId) {
      throw new Error(`models.yaml: ${modelId} must be its own OpenRouter model id, not ${caps.routes.openrouter}`)
    }
    for (const [provider, providerModelId] of routes) {
      const route = `${provider}:${providerModelId}`
      const other = owners.get(route)
      if (other) throw new Error(`models.yaml: ${modelId} and ${other} share the route ${route}`)
      owners.set(route, modelId)
    }
  }
  return owners
}

function validate(models: Map<string, ModelCapabilities>): void {
  const ranks = new Map<number, string>()
  for (const [modelId, caps] of models) {
    if (caps.tier !== undefined && !(DECLARED_TIERS as readonly string[]).includes(caps.tier)) {
      throw new Error(`models.yaml: ${modelId} has unknown tier "${caps.tier}" (allowed: ${DECLARED_TIERS.join(", ")})`)
    }
    if (caps.recommended !== undefined) {
      if (!Number.isInteger(caps.recommended) || caps.recommended < 1) {
        throw new Error(`models.yaml: ${modelId} recommended rank must be a positive integer`)
      }
      const other = ranks.get(caps.recommended)
      if (other) throw new Error(`models.yaml: ${modelId} and ${other} share recommended rank ${caps.recommended}`)
      if (caps.tier !== undefined || caps.supersededBy !== undefined) {
        throw new Error(`models.yaml: ${modelId} is recommended, so it cannot have a tier or a successor`)
      }
      ranks.set(caps.recommended, modelId)
    }
    if (caps.supersededBy !== undefined) {
      const successor = models.get(caps.supersededBy)
      if (!successor || !isChat(successor)) {
        throw new Error(
          `models.yaml: ${modelId} is superseded by ${caps.supersededBy}, which is not a chat model in the registry`
        )
      }
      if (successor.supersededBy !== undefined) {
        throw new Error(`models.yaml: ${modelId} is superseded by ${caps.supersededBy}, which is itself superseded`)
      }
    }
  }
}

export function parseModelRegistry(content: string): ModelRegistry {
  const parsed = yaml.parse(content) as ModelsYaml

  const models = new Map<string, ModelCapabilities>()
  for (const [modelId, capabilities] of Object.entries(parsed.models)) {
    models.set(modelId, capabilities)
  }
  validate(models)
  const routeOwners = routeIndex(models)
  const modelIdOf = (ref: string) => (models.has(ref) ? ref : routeOwners.get(ref))
  const entry = (ref: string) => {
    const modelId = modelIdOf(ref)
    return modelId === undefined ? undefined : models.get(modelId)
  }

  return {
    getCapabilities(modelId: string): ModelCapabilities | undefined {
      return entry(modelId)
    },

    modelIdOf,

    getRoutes(modelId: string): ModelRoute[] {
      return Object.entries(entry(modelId)?.routes ?? {}).map(([provider, providerModelId]) => ({
        provider,
        providerModelId,
        route: `${provider}:${providerModelId}`,
      }))
    },

    supportsVision(modelId: string): boolean {
      const caps = entry(modelId)
      return caps?.inputModalities.includes("image") ?? false
    },

    supportsInputModality(modelId: string, modality: InputModality): boolean {
      const caps = entry(modelId)
      return caps?.inputModalities.includes(modality) ?? false
    },

    supportsOutputModality(modelId: string, modality: OutputModality): boolean {
      const caps = entry(modelId)
      return caps?.outputModalities.includes(modality) ?? false
    },

    supportsAudioInput(modelId: string): boolean {
      const caps = entry(modelId)
      return caps?.inputModalities.includes("audio") ?? false
    },

    getAudioPricePerHour(modelId: string): number | undefined {
      return entry(modelId)?.audioPricePerHour
    },

    isChatModel(modelId: string): boolean {
      const caps = entry(modelId)
      return caps ? isChat(caps) : false
    },

    isSingleRegion(modelId: string): boolean {
      return entry(modelId)?.singleRegion === true
    },

    getModelIds(): string[] {
      return Array.from(models.keys())
    },

    getTier(modelId: string): ModelTier {
      return entry(modelId)?.tier ?? "standard"
    },

    getRecommendedRank(modelId: string): number | null {
      return entry(modelId)?.recommended ?? null
    },

    getSuccessor(modelId: string): string | null {
      return entry(modelId)?.supersededBy ?? null
    },

    getLab(modelId: string): string {
      const id = modelIdOf(modelId) ?? modelId
      return id.slice(0, id.indexOf("/"))
    },
  }
}
