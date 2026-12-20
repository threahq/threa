import type { ComponentConfig } from "@threahq/agent-runtime"
import { MEMORY_COMPONENT_PATHS } from "@threahq/memory"

export interface ResearcherConfig extends ComponentConfig {
  maxResultsPerSearch?: number
}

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

export interface SessionCompactionConfig extends ComponentConfig {
  temperature: number
  systemPrompt: string
  maxTokens: number
}

export const COMPONENT_PATHS = {
  ...MEMORY_COMPONENT_PATHS,
  STREAM_NAMING: "stream-naming",
  COMPANION_AGENT: "companion:agent",
  COMPANION_RESEARCHER: "companion:researcher",
  COMPANION_SESSION_COMPACTION: "companion:session-compaction",
  GENERAL_RESEARCHER: "general:researcher",
  TOOL_GUARDIAN: "agents:tool-guardian",
  ATTACHMENT_IMAGE_CAPTION: "attachments:image-caption",
} as const

export type AnyComponentConfig = ComponentConfig | GeneralResearcherConfig
