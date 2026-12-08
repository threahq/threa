import { describe, expect, it } from "bun:test"
import { BUILT_IN_AGENTS, ARIADNE_AGENT_ID, applyBuiltInAgentPatch } from "./built-in-agents"

describe("applyBuiltInAgentPatch", () => {
  it("round-trips an escalationModel override, including disabling it", () => {
    const base = BUILT_IN_AGENTS[ARIADNE_AGENT_ID]
    const context = { workspaceId: "ws_1", agentId: ARIADNE_AGENT_ID }

    const overridden = applyBuiltInAgentPatch(
      base,
      { escalationModel: "openrouter:anthropic/claude-opus-4.5" },
      context
    )
    expect(overridden.escalationModel).toBe("openrouter:anthropic/claude-opus-4.5")

    const disabled = applyBuiltInAgentPatch(base, { escalationModel: null }, context)
    expect(disabled.escalationModel).toBeNull()
  })
})
