import { describe, expect, test } from "bun:test"
import { AgentToolNames } from "./constants"
import { TOOL_TIERS_BY_NAME, ToolTiers, isAgentToolName, requiresGuardianReview, tierOfTool } from "./tool-tiers"

describe("TOOL_TIERS_BY_NAME", () => {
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
