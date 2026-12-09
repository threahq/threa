import {
  createReadUrlTool,
  createWebSearchTool,
  createGeneralResearchTool,
  negotiateCapabilities,
  runGeneralResearch,
  type AgentTool,
  type WebSearchEngine,
} from "@threahq/agent-runtime/runtime"
import type { AgentRuntimeAI } from "@threahq/agent-runtime/runtime"
import type { CostContext } from "@threahq/agent-runtime"
import type { ToolPrivacyCategory } from "@threahq/types"
import type { LanguageModel } from "ai"
import { createEnclaveReadAttachmentTool, type EnclaveAttachmentStore } from "./attachment-tool"

export interface EnclaveToolDeps {
  ai: AgentRuntimeAI
  model: LanguageModel
  modelString: string
  costContext: CostContext
  webSearchEngines?: WebSearchEngine[]
  currentTime?: string
  timezone?: string
  allowedCategories?: ToolPrivacyCategory[]
  attachments?: EnclaveAttachmentStore
}

export function buildEnclaveTools(deps: EnclaveToolDeps): AgentTool[] {
  const localTools: AgentTool[] = deps.attachments ? [createEnclaveReadAttachmentTool(deps.attachments)] : []

  const webTools = (): AgentTool[] => {
    const tools: AgentTool[] = []
    if (deps.webSearchEngines && deps.webSearchEngines.length > 0) {
      tools.push(
        createWebSearchTool({
          engines: deps.webSearchEngines,
          currentTime: deps.currentTime,
          timezone: deps.timezone,
        })
      )
    }
    tools.push(createReadUrlTool({ supportsVision: true }))
    return tools
  }

  const research = createGeneralResearchTool({
    scope: "web-only",
    runGeneralResearch: (query, { signal, onSubstep, deadlineAt }) =>
      runGeneralResearch(
        {
          ai: deps.ai,
          model: deps.model,
          modelString: deps.modelString,
          telemetry: { functionId: "enclave-general-research" },
        },
        { query, tools: webTools(), costContext: deps.costContext, signal, deadlineAt, onSubstep }
      ),
  })

  return negotiateCapabilities({
    streamPolicy: deps.allowedCategories,
    tools: [...localTools, ...webTools(), research],
  }).tools
}
