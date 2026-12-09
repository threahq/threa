import { describe, expect, test } from "bun:test"
import { AgentToolNames } from "./constants"
import { TOOL_TIERS_BY_NAME, ToolTiers, isAgentToolName, requiresGuardianReview, tierOfTool } from "./tool-tiers"

describe("TOOL_TIERS_BY_NAME", () => {
  // The one tool that carries the user's own authority: delegate_task compiles
  // a brief and hands it to the user's local agent, which executes with their
  // credentials on their machine. If a future edit drops it back to tier 1 the
  // guardian silently stops running on the highest-authority action in the
  // product, with no other signal — so it is asserted by name, not derived.
  test("delegate_task is guarded", () => {
    expect(TOOL_TIERS_BY_NAME[AgentToolNames.DELEGATE_TASK]).toBe(ToolTiers.GUARDED)
  })

  test("should keep run_command and update_user_settings guarded when tiers change", () => {
    expect({
      run_command: requiresGuardianReview(TOOL_TIERS_BY_NAME[AgentToolNames.RUN_COMMAND]),
      update_user_settings: requiresGuardianReview(TOOL_TIERS_BY_NAME[AgentToolNames.UPDATE_USER_SETTINGS]),
    }).toEqual({ run_command: true, update_user_settings: true })
  })
})

describe("tierOfTool", () => {
  // Host-local tools (the enclave's in-process readers) are not in the registry.
  // They read what the model already sees, so unchecked is correct — but the
  // fallback must be tier 1 by decision, not by an undefined leaking through.
  test("an unregistered name resolves to tier 1, not undefined", () => {
    expect(isAgentToolName("enclave_local_reader")).toBe(false)
    expect(tierOfTool("enclave_local_reader")).toBe(ToolTiers.UNCHECKED)
  })
})

describe("requiresGuardianReview", () => {
  test("gates at tier 2 and above", () => {
    expect(requiresGuardianReview(ToolTiers.UNCHECKED)).toBe(false)
    expect(requiresGuardianReview(ToolTiers.GUARDED)).toBe(true)
    expect(requiresGuardianReview(ToolTiers.CONFIRMED)).toBe(true)
  })
})
