import { describe, expect, test } from "bun:test"
import { AGENT_TOOL_NAMES, AgentToolNames, TOOL_TIERS_BY_NAME, ToolTiers } from "@threahq/types"
import { DRAFT_TEST_EXCLUDED_TOOLS, stripDraftTestExcludedTools } from "./config"

describe("DRAFT_TEST_EXCLUDED_TOOLS", () => {
  test("excludes every guarded tool, so the next one cannot be forgotten", () => {
    const guarded = AGENT_TOOL_NAMES.filter((name) => TOOL_TIERS_BY_NAME[name] >= ToolTiers.GUARDED)

    expect(guarded.length).toBeGreaterThan(0)
    for (const name of guarded) {
      expect(DRAFT_TEST_EXCLUDED_TOOLS.has(name)).toBe(true)
    }
  })
})

describe("stripDraftTestExcludedTools", () => {
  test("removes excluded tools, keeps the rest", () => {
    const stripped = stripDraftTestExcludedTools([
      AgentToolNames.SEND_MESSAGE,
      AgentToolNames.SAVE_MEMO,
      AgentToolNames.WEB_SEARCH,
      AgentToolNames.DELEGATE_TASK,
      AgentToolNames.SCHEDULE_FOLLOW_UP,
    ])
    expect(stripped).toEqual([AgentToolNames.SEND_MESSAGE, AgentToolNames.WEB_SEARCH])
  })
})
