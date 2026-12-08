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

/**
 * The enclave-safe tool surface for an E2E turn.
 *
 * Only the primitives that call external services DIRECTLY — `web_search`
 * (the configured search engines) and `read_url` (`fetch` with SSRF guards) — are available inside the
 * enclave; the workspace/GitHub/Linear tools need a backend callback the enclave
 * deliberately cannot make (zero plaintext egress). `general_research` runs the
 * SAME bounded loop the backend persona uses, but driving only that web subset,
 * entirely in-process: no backend round-trip, plaintext never leaves the enclave.
 *
 * Without a search engine, `web_search` is omitted (and the researcher runs
 * URL-only) — a degraded but functional surface, not a failure.
 */
export interface EnclaveToolDeps {
  /** The enclave's AI over its single OpenRouter connection (usage accumulates into the turn's total). */
  ai: AgentRuntimeAI
  /** Resolved model handle; opaque to the enclave AI, which keys off `modelString`. */
  model: LanguageModel
  /** Bare model id (no `openrouter:` prefix) the loop forwards as `modelString`. */
  modelString: string
  costContext: CostContext
  /** Engines for `web_search`; when empty, web search is unavailable. */
  webSearchEngines?: WebSearchEngine[]
  /** Invocation time, used to ground recency-sensitive web searches. */
  currentTime?: string
  timezone?: string
  /**
   * Per-stream tool-privacy policy from the session assignment. `undefined` = no
   * restriction (full surface). Every tool the enclave builds is in the `web`
   * category, so when `web` is not allowed the enclave runs with no tools at all
   * — a pure model turn that can still reply (`send_message` is never gated).
   */
  allowedCategories?: ToolPrivacyCategory[]
  /**
   * This turn's attachment refs + inline ciphertext, powering `read_attachment`.
   * The tool is NOT behind the privacy gate: the files are the conversation's
   * own content (their refs already ride the messages the model reads), not
   * workspace reads or web egress.
   */
  attachments?: EnclaveAttachmentStore
}

export function buildEnclaveTools(deps: EnclaveToolDeps): AgentTool[] {
  // Conversation-local tools carry empty `categories` (see `attachments`), so
  // the policy filter below never drops them.
  const localTools: AgentTool[] = deps.attachments ? [createEnclaveReadAttachmentTool(deps.attachments)] : []

  // The web primitives, built fresh on demand. The top-level loop and the
  // research sub-loop each get their OWN instances (the sub-loop runs the same
  // tool defs under a separate AgentRuntime), so this is a factory, not a shared
  // array — a future stateful tool then keeps per-loop state isolated by design.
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
    // The enclave only serves e2e-capable personas, which run vision-capable
    // models — and it already feeds images to the model via the ungated
    // read_attachment tool above — so read_url may return images here too.
    tools.push(createReadUrlTool({ supportsVision: true }))
    return tools
  }

  // general_research drives the web subset only (no nested sub-agent, no
  // workspace/integration tools the enclave can't reach). Reuses the shared
  // loop; `web-only` keeps the advertised reach honest.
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

  // The owner's per-stream policy folds over each tool's OWN declared
  // categories through the same `negotiateCapabilities` chokepoint the
  // companion uses: the entire web surface (web_search, read_url,
  // general_research) drops together when `web` is not allowed — honest about
  // the privacy the stream keeps without crippling files the model was
  // already shown.
  return negotiateCapabilities({
    streamPolicy: deps.allowedCategories,
    tools: [...localTools, ...webTools(), research],
  }).tools
}
