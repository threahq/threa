import { describe, expect, it } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { BUILT_IN_AGENTS, ARIADNE_AGENT_ID, applyBuiltInAgentPatch } from "./built-in-agents"

describe("Ariadne built-in config", () => {
  it("uses model ids documented in docs/model-reference.md (INV-16)", () => {
    const reference = readFileSync(join(__dirname, "../../../../../docs/model-reference.md"), "utf-8")
    for (const agent of Object.values(BUILT_IN_AGENTS)) {
      expect(reference).toContain(agent.model)
      if (agent.escalationModel) expect(reference).toContain(agent.escalationModel)
    }
  })
})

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
