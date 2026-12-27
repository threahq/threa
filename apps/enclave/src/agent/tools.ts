import {
  createReadUrlTool,
  createWebSearchTool,
  createGeneralResearchTool,
  negotiateCapabilities,
  runGeneralResearch,
  urlHasProvenance,
  type AgentTool,
  type ToolGuardian,
  type UrlProvenanceSources,
  type WebSearchEngine,
} from "@threahq/agent-runtime/runtime"
import type { AgentRuntimeAI } from "@threahq/agent-runtime/runtime"
import type { CostContext } from "@threahq/agent-runtime"
import { AgentToolNames, type ToolPrivacyCategory } from "@threahq/types"
import type { LanguageModel, ModelMessage } from "ai"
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
  conversationMessages: readonly ModelMessage[]
}

const URL_REFUSAL =
  "Refused: this URL did not come from the conversation or a search result. In an encrypted chat, links Ariadne writes herself or finds on pages she reads are never fetched, because the request could carry chat text out of the enclave. Use a link the user shared or one a search returned."
const GUARDED_REFUSAL = "Refused: in an encrypted chat there is no one to approve this call, so it is never run."

export const encryptedChatGuardian: ToolGuardian = {
  review: async ({ concern }) => ({
    allowed: false,
    reason: concern === "fetch_egress" ? URL_REFUSAL : GUARDED_REFUSAL,
  }),
}

export function buildEnclaveTools(deps: EnclaveToolDeps): AgentTool[] {
  const localTools: AgentTool[] = deps.attachments ? [createEnclaveReadAttachmentTool(deps.attachments)] : []

  const provenance: UrlProvenanceSources = {
    vouchingTools: new Set([AgentToolNames.WEB_SEARCH, AgentToolNames.READ_ATTACHMENT]),
    trustedMessages: deps.conversationMessages,
  }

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
    tools.push(
      createReadUrlTool({
        supportsVision: true,
        urlNeedsReview: (url, messages) => !urlHasProvenance(messages, url, provenance),
      })
    )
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
          toolGuardian: encryptedChatGuardian,
        },
        { query, tools: webTools(), costContext: deps.costContext, signal, deadlineAt, onSubstep }
      ),
  })

  return negotiateCapabilities({
    streamPolicy: deps.allowedCategories,
    tools: [...localTools, ...webTools(), research],
  }).tools
}
