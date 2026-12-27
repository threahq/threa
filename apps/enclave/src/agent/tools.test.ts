import { describe, expect, it } from "vitest"
import { createWebSearchEngines, enclaveToolNamesForPolicy, type AgentRuntimeAI } from "@threahq/agent-runtime/runtime"
import { AgentToolNames } from "@threahq/types"
import type { ToolPrivacyCategory } from "@threahq/types"
import type { LanguageModel } from "ai"
import { buildEnclaveTools } from "./tools"

const ai = {
  generateTextWithTools: async () => ({ text: "", toolCalls: [], response: { messages: [] } }),
} as AgentRuntimeAI
const model = {} as LanguageModel
const costContext = { workspaceId: "ws_test", sessionId: "session_test" }

function toolNames(exaApiKey?: string, allowedCategories?: ToolPrivacyCategory[]): string[] {
  return buildEnclaveTools({
    ai,
    model,
    modelString: "anthropic/claude-sonnet-4.6",
    costContext,
    webSearchEngines: createWebSearchEngines({ exa: exaApiKey }),
    allowedCategories,
    conversationMessages: [],
  }).map((t) => t.name)
}

describe("buildEnclaveTools", () => {
  it("builds no tools when the policy forbids web (every enclave tool is web egress)", () => {
    expect(toolNames("exa-test", [])).toEqual([])
    expect(toolNames("exa-test", ["workspace"])).toEqual([])
  })

  it("keeps the conversation-local read_attachment under a no-web policy (empty categories)", () => {
    const tools = buildEnclaveTools({
      ai,
      model,
      modelString: "anthropic/claude-sonnet-4.6",
      costContext,
      webSearchEngines: createWebSearchEngines({ exa: "exa-test" }),
      allowedCategories: [],
      attachments: { refsById: new Map(), ciphertextById: new Map() },
      conversationMessages: [],
    })
    expect(tools.map((t) => t.name)).toEqual(["read_attachment"])
  })

  it.each<{ policy: ToolPrivacyCategory[] | null }>([
    { policy: null },
    { policy: [] },
    { policy: ["web"] },
    { policy: ["workspace"] },
  ])("should offer exactly the tools the backend's prompt names when the policy is $policy", ({ policy }) => {
    const built = buildEnclaveTools({
      ai,
      model,
      modelString: "anthropic/claude-sonnet-4.6",
      costContext,
      webSearchEngines: createWebSearchEngines({ exa: "exa-test" }),
      allowedCategories: policy ?? undefined,
      attachments: { refsById: new Map(), ciphertextById: new Map() },
      conversationMessages: [],
    }).map((t) => t.name)

    expect([...built, AgentToolNames.SEND_MESSAGE].sort()).toEqual(enclaveToolNamesForPolicy(policy).sort())
  })
})
