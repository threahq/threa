import { describe, expect, test } from "bun:test"
import { AgentToolNames, DEFAULT_USER_PREFERENCES, type UserPreferences } from "@threahq/types"
import { parseGuideArticle } from "@threahq/user-guide"
import { buildToolSet, type ToolSetConfig } from "./tool-set"
import type { WorkspaceToolDeps } from "../tools/tool-deps"

const preferences: UserPreferences = {
  ...DEFAULT_USER_PREFERENCES,
  workspaceId: "ws_1",
  userId: "usr_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

function toolNames(config: Partial<ToolSetConfig>): string[] {
  return buildToolSet({ enabledTools: null, ...config }).map((tool) => tool.name)
}

/**
 * `update_user_settings` is available exactly when its deps were constructed —
 * there is no second condition inside `buildToolSet` to drift from the one in
 * `persona-agent`. These assert the seam: deps present → tool offered, deps
 * absent → tool does not exist, so the model is never told about a capability
 * it would only be refused.
 */
describe("update_user_settings availability", () => {
  const settings = { updateSettings: async () => ({ before: preferences, after: preferences }) }

  test("is built when the caller supplied settings deps", () => {
    expect(toolNames({ settings })).toContain(AgentToolNames.UPDATE_USER_SETTINGS)
  })

  test("is absent when the persona has it disabled, even with deps", () => {
    expect(toolNames({ settings, enabledTools: [AgentToolNames.WEB_SEARCH] })).not.toContain(
      AgentToolNames.UPDATE_USER_SETTINGS
    )
  })
})

const workspace: WorkspaceToolDeps = {
  db: {} as WorkspaceToolDeps["db"],
  workspaceId: "ws_1",
  accessibleStreamIds: ["stream_1"],
  invokingUserId: "usr_1",
  memoViewerUserId: undefined,
  memoAudience: { kind: "users", userIds: ["usr_1"] },
  peopleViewer: { kind: "user", userId: "usr_1" },
  searchService: {} as WorkspaceToolDeps["searchService"],
  storage: {} as WorkspaceToolDeps["storage"],
  attachmentService: {} as WorkspaceToolDeps["attachmentService"],
  memoExplorer: {} as WorkspaceToolDeps["memoExplorer"],
}

describe("run_command availability", () => {
  const sandbox = { threaApi: false, internet: async () => false, run: async () => ({}) as never }

  test("is built with workspace and sandbox deps", () => {
    expect(toolNames({ workspace, sandbox })).toContain(AgentToolNames.RUN_COMMAND)
  })

  test("is absent without a sandbox runner", () => {
    expect(toolNames({ workspace })).not.toContain(AgentToolNames.RUN_COMMAND)
  })
})

describe("threa_guide availability", () => {
  const guideArticles = [
    parseGuideArticle(
      "meet-ariadne",
      "---\ntitle: Meet Ariadne\nsummary: What she is\nsection: agents\norder: 1\n---\n\n# Meet Ariadne\n\nBody."
    ),
  ]

  test("should build threa_guide only when guide articles are provided and the tool is enabled", () => {
    expect({
      provided: toolNames({ guideArticles }).includes(AgentToolNames.THREA_GUIDE),
      withoutArticles: toolNames({}).includes(AgentToolNames.THREA_GUIDE),
      disabled: toolNames({ guideArticles, enabledTools: [AgentToolNames.WEB_SEARCH] }).includes(
        AgentToolNames.THREA_GUIDE
      ),
    }).toEqual({ provided: true, withoutArticles: false, disabled: false })
  })
})

describe("report_back availability", () => {
  const reportBack = { reportBack: async () => ({ status: "ok" }) as never }

  test("should build report_back when the persona's enabledTools omits it", () => {
    expect({
      restricted: toolNames({ reportBack, enabledTools: [AgentToolNames.WEB_SEARCH] }).includes(
        AgentToolNames.REPORT_BACK
      ),
      withoutDeps: toolNames({ enabledTools: [AgentToolNames.WEB_SEARCH] }).includes(AgentToolNames.REPORT_BACK),
    }).toEqual({ restricted: true, withoutDeps: false })
  })
})
