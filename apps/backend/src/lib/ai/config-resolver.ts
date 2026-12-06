import type { ComponentConfig } from "@threahq/agent-runtime"

export interface BoundaryExtractionConfig extends ComponentConfig {
  systemPrompt: string
}

export interface StreamNamingConfig extends ComponentConfig {
  temperature: number
}

export interface MemoClassifierConfig extends ComponentConfig {
  temperature: number
}

export interface MemoMemorizerConfig extends ComponentConfig {
  temperature: number
}

export interface SuggestionExtractorConfig extends ComponentConfig {
  temperature: number
}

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

export interface CompanionAgentConfig extends ComponentConfig {
  temperature: number
}

export interface ImageCaptionConfig extends ComponentConfig {
  temperature: number
  systemPrompt: string
  userPrompt: string
  maxTokens: number
}

/** Convention: "component" or "component:subcomponent" */
export const COMPONENT_PATHS = {
  BOUNDARY_EXTRACTION: "boundary-extraction",
  STREAM_NAMING: "stream-naming",
  MEMO_CLASSIFIER: "memo:classifier",
  MEMO_MEMORIZER: "memo:memorizer",
  SUGGESTION_EXTRACTOR: "saved-suggestions:extractor",
  COMPANION_AGENT: "companion:agent",
  COMPANION_RESEARCHER: "companion:researcher",
  GENERAL_RESEARCHER: "general:researcher",
  TOOL_GUARDIAN: "agents:tool-guardian",
  ATTACHMENT_IMAGE_CAPTION: "attachments:image-caption",
  EMBEDDING: "embedding",
} as const

export type ComponentPath = (typeof COMPONENT_PATHS)[keyof typeof COMPONENT_PATHS]

/** Maps component paths to their config types for resolve<T>() inference. */
export interface PathConfigMap {
  "boundary-extraction": BoundaryExtractionConfig
  "stream-naming": StreamNamingConfig
  "memo:classifier": MemoClassifierConfig
  "memo:memorizer": MemoMemorizerConfig
  "saved-suggestions:extractor": SuggestionExtractorConfig
  "companion:agent": CompanionAgentConfig
  "companion:researcher": ResearcherConfig
  "general:researcher": GeneralResearcherConfig
  "agents:tool-guardian": ComponentConfig
  "attachments:image-caption": ImageCaptionConfig
  embedding: ComponentConfig
}

/** Every shape `resolve` can return: model-pinned components plus the researcher. */
export type AnyComponentConfig = ComponentConfig | GeneralResearcherConfig
