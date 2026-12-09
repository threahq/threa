import type { AI, CostContext, ConfigResolver } from "@threahq/agent-runtime"
import { runGeneralResearch, type AgentTool, type GeneralResearchResult } from "../runtime"
import { COMPONENT_PATHS, type GeneralResearcherConfig } from "../../../lib/ai/config-resolver"
import { GENERAL_RESEARCH_MODEL_ID } from "./config"

export type { GeneralResearchResult } from "@threahq/agent-runtime"

export interface GeneralResearchInput {
  workspaceId: string
  query: string
  conversationContext?: string
  tools: AgentTool[]
  modelId?: string
  costContext: CostContext
  signal: AbortSignal
  deadlineAt: number
  onSubstep: (text: string) => void
}

export interface GeneralResearcherDeps {
  ai: AI
  configResolver: ConfigResolver
}

export class GeneralResearcher {
  constructor(private readonly deps: GeneralResearcherDeps) {}

  async research(input: GeneralResearchInput): Promise<GeneralResearchResult> {
    const config = await this.deps.configResolver.resolve<GeneralResearcherConfig>(COMPONENT_PATHS.GENERAL_RESEARCHER)
    const modelId = config.modelId ?? input.modelId ?? GENERAL_RESEARCH_MODEL_ID
    const parsed = this.deps.ai.parseModel(modelId)

    return runGeneralResearch(
      {
        ai: this.deps.ai,
        model: this.deps.ai.getLanguageModel(modelId),
        modelString: modelId,
        temperature: config.temperature,
        maxIterations: config.maxIterations,
        telemetry: {
          functionId: "general-research-loop",
          metadata: {
            model_id: parsed.modelId,
            model_provider: parsed.modelProvider,
            model_name: parsed.modelName,
          },
        },
      },
      {
        workspaceId: input.workspaceId,
        query: input.query,
        conversationContext: input.conversationContext,
        tools: input.tools,
        costContext: input.costContext,
        signal: input.signal,
        deadlineAt: input.deadlineAt,
        onSubstep: input.onSubstep,
      }
    )
  }
}
