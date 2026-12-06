/**
 * Production config resolver: default configs for all AI components, sourced
 * from their co-located config.ts files (INV-43). Optional construction-time
 * overrides for testing or per-environment configuration.
 */

import {
  createStaticConfigResolver as createComponentConfigResolver,
  type ConfigResolver,
  type ComponentConfig,
} from "@threahq/agent-runtime"
import { MEMORY_COMPONENT_DEFAULTS } from "@threahq/memory"
import type { AnyComponentConfig } from "./config-resolver"
import { COMPONENT_PATHS } from "./config-resolver"

import { DYNAMIC_NAMING_MODEL_ID, DYNAMIC_NAMING_TEMPERATURE } from "../../features/dynamic-naming"
import {
  SUGGESTION_EXTRACTOR_MODEL_ID,
  SUGGESTION_EXTRACTOR_TEMPERATURE,
} from "../../features/saved-suggestions/config"
import {
  WORKSPACE_AGENT_MODEL_ID,
  WORKSPACE_AGENT_TEMPERATURE,
  WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
  GENERAL_RESEARCH_TEMPERATURE,
  GENERAL_RESEARCH_MAX_ITERATIONS,
  COMPANION_MODEL_ID,
  COMPANION_TEMPERATURE,
  TOOL_GUARDIAN_MODEL_ID,
  TOOL_GUARDIAN_TEMPERATURE,
  TOOL_GUARDIAN_SYSTEM_PROMPT,
} from "../../features/agents"
import {
  IMAGE_CAPTION_MODEL_ID,
  IMAGE_CAPTION_TEMPERATURE,
  IMAGE_CAPTION_MAX_TOKENS,
  IMAGE_CAPTION_SYSTEM_PROMPT,
  IMAGE_CAPTION_USER_PROMPT,
} from "../../features/attachments"

function buildDefaultConfigs(): Map<string, AnyComponentConfig> {
  const configs = new Map<string, AnyComponentConfig>(
    MEMORY_COMPONENT_DEFAULTS as ReadonlyMap<string, AnyComponentConfig>
  )

  configs.set(COMPONENT_PATHS.STREAM_NAMING, {
    modelId: DYNAMIC_NAMING_MODEL_ID,
    temperature: DYNAMIC_NAMING_TEMPERATURE,
  })

  configs.set(COMPONENT_PATHS.SUGGESTION_EXTRACTOR, {
    modelId: SUGGESTION_EXTRACTOR_MODEL_ID,
    temperature: SUGGESTION_EXTRACTOR_TEMPERATURE,
  })

  configs.set(COMPONENT_PATHS.COMPANION_AGENT, {
    modelId: COMPANION_MODEL_ID,
    temperature: COMPANION_TEMPERATURE,
  })

  configs.set(COMPONENT_PATHS.COMPANION_RESEARCHER, {
    modelId: WORKSPACE_AGENT_MODEL_ID,
    temperature: WORKSPACE_AGENT_TEMPERATURE,
    maxResultsPerSearch: WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH,
  })

  // No modelId: the researcher runs the calling turn's model (GeneralResearcher
  // falls back to GENERAL_RESEARCH_MODEL_ID when there is no calling turn). A
  // modelId reaching it from here would be indistinguishable from an eval's
  // deliberate override, which must win over the turn (INV-44/45).
  configs.set(COMPONENT_PATHS.GENERAL_RESEARCHER, {
    temperature: GENERAL_RESEARCH_TEMPERATURE,
    maxIterations: GENERAL_RESEARCH_MAX_ITERATIONS,
  })

  configs.set(COMPONENT_PATHS.TOOL_GUARDIAN, {
    modelId: TOOL_GUARDIAN_MODEL_ID,
    temperature: TOOL_GUARDIAN_TEMPERATURE,
    systemPrompt: TOOL_GUARDIAN_SYSTEM_PROMPT,
  })

  configs.set(COMPONENT_PATHS.ATTACHMENT_IMAGE_CAPTION, {
    modelId: IMAGE_CAPTION_MODEL_ID,
    temperature: IMAGE_CAPTION_TEMPERATURE,
    maxTokens: IMAGE_CAPTION_MAX_TOKENS,
    systemPrompt: IMAGE_CAPTION_SYSTEM_PROMPT,
    userPrompt: IMAGE_CAPTION_USER_PROMPT,
  })

  return configs
}

const DEFAULT_CONFIGS = buildDefaultConfigs()

export interface StaticConfigResolverOptions {
  /** Overrides per component path, merged onto defaults (overrides win). */
  overrides?: Partial<Record<string, Partial<ComponentConfig>>>
}

export function createStaticConfigResolver(options: StaticConfigResolverOptions = {}): ConfigResolver {
  return createComponentConfigResolver({ defaults: DEFAULT_CONFIGS, overrides: options.overrides })
}

export const defaultConfigResolver = createStaticConfigResolver()
