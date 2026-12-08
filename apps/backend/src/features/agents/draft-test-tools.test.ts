import { describe, expect, test } from "bun:test"
import { AGENT_TOOL_NAMES, AgentToolNames, TOOL_TIERS_BY_NAME, ToolTiers } from "@threahq/types"
import { DRAFT_TEST_EXCLUDED_TOOLS, stripDraftTestExcludedTools } from "./config"

describe("DRAFT_TEST_EXCLUDED_TOOLS", () => {
  /**
   * Derived rather than listed, because the list above is hand-maintained and
   * hand-maintained sets go stale silently: `update_user_settings` was added to
   * the tier table and to the toolset but not here, so a persona under test
   * could write the tester's REAL preferences — which outlive the ephemeral
   * test stream, the exact thing this set exists to prevent. Tier 2 means
   * "durable state outside this stream or acts with the user's authority", so
   * every tier-2 tool qualifies by definition.
   */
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
