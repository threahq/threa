import type { ComponentConfig } from "@threahq/agent-runtime"
import { MEMORY_COMPONENT_PATHS } from "@threahq/memory"

export interface ResearcherConfig extends ComponentConfig {
  maxResultsPerSearch?: number
}

/**
 * The one config whose `modelId` is optional: the general researcher takes the
 * calling turn's model unless something deliberately pins one. Production
 * therefore registers no default model for it, so a present `modelId` here
 * always means an explicit override (an eval's `componentOverrides`, a `-m`
 * permutation) and outranks the caller's turn model.
 */
export interface GeneralResearcherConfig {
  modelId?: string
  temperature?: number
  systemPrompt?: string
  maxIterations?: number
  [key: string]: unknown
}

export interface ImageCaptionConfig extends ComponentConfig {
  temperature: number
  systemPrompt: string
  userPrompt: string
  maxTokens: number
}

/** Convention: "component" or "component:subcomponent" */
export const COMPONENT_PATHS = {
  ...MEMORY_COMPONENT_PATHS,
  STREAM_NAMING: "stream-naming",
  COMPANION_AGENT: "companion:agent",
  COMPANION_RESEARCHER: "companion:researcher",
  GENERAL_RESEARCHER: "general:researcher",
  TOOL_GUARDIAN: "agents:tool-guardian",
  ATTACHMENT_IMAGE_CAPTION: "attachments:image-caption",
} as const

/** Every shape `resolve` can return: model-pinned components plus the researcher. */
export type AnyComponentConfig = ComponentConfig | GeneralResearcherConfig
