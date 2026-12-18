import type { ModelMessage, Tool } from "ai"
import { z } from "zod"
import {
  ToolTiers,
  TOOL_TIERS_BY_NAME,
  tierOfTool,
  type AgentStepType,
  type AgentToolEffect,
  type ToolPrivacyCategory,
  type ToolTier,
  type TraceSource,
  type SourceItem,
} from "@threahq/types"
import type { ToolGuardianConcern } from "./tool-guardian"

export type InjectionScreenVerdict = "suspect" | "clean" | "unjudged"

export interface AgentToolResult {
  output: string
  multimodal?: Array<
    { type: "image"; url: string } | { type: "file"; data: string; mediaType: string; filename?: string }
  >
  sources?: SourceItem[]
  systemContext?: string
  injectionScreen?: InjectionScreenVerdict
  provenanceStreamIds?: string[]
}

export type ExecutionPhase = "early" | "normal"

export interface AgentToolConfig<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  categories: readonly ToolPrivacyCategory[]
  tier?: ToolTier
  promptBlock?: string
  inputSchema: TSchema
  execute: (
    input: z.infer<TSchema>,
    opts: {
      toolCallId: string
      onProgress?: (substep: string) => void
      signal?: AbortSignal
    }
  ) => Promise<AgentToolResult>
  guardianConcern?: (
    input: z.infer<TSchema>,
    opts: { toolCallId: string; messages: ModelMessage[] }
  ) => Promise<ToolGuardianConcern | null>
  executionPhase?: ExecutionPhase
  trace: {
    stepType: AgentStepType
    hidden?: boolean
    formatContent: (input: z.infer<TSchema>, result: AgentToolResult) => string
    extractSources?: (input: z.infer<TSchema>, result: AgentToolResult) => TraceSource[]
    effects?: (input: z.infer<TSchema>, result: AgentToolResult) => AgentToolEffect[]
  }
}

export interface AgentTool {
  readonly name: string
  readonly config: AgentToolConfig
}

export function defineAgentTool<TSchema extends z.ZodTypeAny>(config: AgentToolConfig<TSchema>): AgentTool {
  if (config.tier !== undefined) {
    throw new Error(
      `Tool "${config.name}" sets \`tier\` at its definition site. The tier comes from TOOL_TIERS_BY_NAME; remove it.`
    )
  }
  return { name: config.name, config: { ...config, tier: tierOfTool(config.name) } as AgentToolConfig }
}

export function tierOfBuiltTool(tool: AgentTool): ToolTier {
  if (tool.name in TOOL_TIERS_BY_NAME) return tierOfTool(tool.name)
  return tool.config.tier ?? ToolTiers.UNCHECKED
}

export function buildToolPromptSections(tools: AgentTool[]): string {
  return tools
    .map((t) => t.config.promptBlock)
    .filter((block): block is string => Boolean(block))
    .join("\n\n")
}

export function toVercelToolDefs(tools: AgentTool[]): Record<string, Tool<any, any>> {
  const defs: Record<string, Tool<any, any>> = {}
  for (const t of tools) {
    defs[t.name] = {
      description: t.config.description,
      inputSchema: t.config.inputSchema,
    } as Tool<any, any>
  }
  return defs
}
