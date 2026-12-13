import { afterEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { CompanionModes, DEFAULT_USER_PREFERENCES, DEFAULT_WORK_SCHEDULE, type UserPreferences } from "@threahq/types"
import type { CompanionPersona } from "@/components/stream-settings/companion-agent-select"
import { getCallPrefs } from "@/stores/call-prefs-store"
import * as streamStore from "@/stores/stream-store"
import * as workspaceStore from "@/stores/workspace-store"
import * as companionRoster from "@/hooks/use-companion-roster"
import { makeAgentBot } from "@/test/workspace-rows"
import { summarizeSettings, useStreamAgentSummary, type SettingsSummaryInput } from "./use-settings-summaries"

const NOW = new Date("2026-11-04T10:00:00Z")

function prefs(overrides: Partial<UserPreferences> = {}): UserPreferences {
  return {
    ...DEFAULT_USER_PREFERENCES,
    workspaceId: "ws_1",
    userId: "usr_1",
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    ...overrides,
  }
}

function input(overrides: Partial<SettingsSummaryInput> = {}): SettingsSummaryInput {
  return {
    preferences: prefs(),
    pause: null,
    pushDevice: "on",
    pushButtonsSupported: true,
    analyticsConfigured: true,
    profile: { name: "Ada", status: null },
    workspaceName: "Acme",
    integrations: { github: { connected: 0, available: true }, linear: { connected: 0, available: true } },
    apiKeys: 2,
    personalBots: 1,
    sharedBots: 0,
    earlyFeatures: 0,
    streamMembers: undefined,
    encryption: "no-key",
    callPrefs: getCallPrefs(),
    ownHours: DEFAULT_WORK_SCHEDULE,
    workspaceHours: DEFAULT_WORK_SCHEDULE,
    defaultAgent: "Ariadne",
    workspaceDefaultAgent: "Ariadne",
    memberCount: 4,
    workspaceSubagentModels: ["model-a", "model-b"],
    stream: undefined,
    streamName: undefined,
    streamAgent: undefined,
    now: NOW,
    ...overrides,
  }
}

describe("summarizeSettings", () => {
  it("never promises pushes while this installation has push off", () => {
    const { pages, values } = summarizeSettings(
      input({ preferences: prefs({ quietOutsideWorkingHours: true }), pushDevice: "server-off" })
    )

    expect({ notifications: pages.notifications, device: values["push-device"] }).toEqual({
      notifications: "Push isn't set up on this server",
      device: "Not set up on this server",
    })
  })

  it("names what holds pushes back: a pause, quiet hours, this device's permission", () => {
    const { pages, values } = summarizeSettings(
      input({
        preferences: prefs({ quietOutsideWorkingHours: true }),
        pause: { until: null, source: "manual" },
        pushDevice: "blocked",
      })
    )

    expect({ notifications: pages.notifications, pause: values.pause, device: values["push-device"] }).toEqual({
      notifications: "Push all · paused · quiet outside working hours · blocked on this device",
      pause: "Notifications paused",
      device: "Blocked on this device",
    })
    expect(summarizeSettings(input()).values.pause).toBe("Not paused")
  })

  it("reads subagent models as the picker resolves them: an empty list follows the workspace's", () => {
    const value = (subagentModels: string[]) =>
      summarizeSettings(input({ preferences: prefs({ subagentModels }) })).values["subagent-models"]

    expect([value([]), value(["model-b"]), value(["model-gone"])]).toEqual([
      "Workspace models · 2",
      "1 model",
      "None allowed",
    ])
  })

  it("names the level a stream left on its default inherits, not its type's default", () => {
    const general = (stream: SettingsSummaryInput["stream"]) => summarizeSettings(input({ stream })).streamPages.general

    expect([
      general({ level: "default", type: "thread", inheritedLevel: "muted" }),
      general({ level: "default", type: "channel", inheritedLevel: "mentions" }),
      general({ level: "everything", type: "thread", inheritedLevel: "muted" }),
    ]).toEqual(["Notify: thread default · muted", "Notify: channel default · mentions only", "Notify: everything"])
  })
})

describe("useStreamAgentSummary", () => {
  afterEach(() => vi.restoreAllMocks())

  const thread = {
    companionMode: CompanionModes.ON,
    companionPersonaId: null,
    agentBotId: null,
    parentStreamId: "stream_sp",
    rootStreamId: "stream_sp",
  }

  function summaryWithRoot(root: { agentBotId: string | null } | undefined) {
    vi.spyOn(workspaceStore, "useWorkspaceBots").mockReturnValue([makeAgentBot("ws_1", "bot_mine", { name: "Pi Box" })])
    vi.spyOn(companionRoster, "useCompanionRoster").mockReturnValue([
      { id: "persona_ariadne", name: "Ariadne" } as CompanionPersona,
    ])
    vi.spyOn(streamStore, "useStreamFromStore").mockImplementation(((
      _workspaceId: string,
      streamId: string | undefined,
      pick: (row: never) => unknown
    ) => (streamId === "stream_sp" && root ? pick(root as never) : undefined)) as never)
    return renderHook(() => useStreamAgentSummary("ws_1", thread)).result.current
  }

  it("should name the scratchpad's bot for a thread of a scratchpad whose agent is a bot", () => {
    expect(summaryWithRoot({ agentBotId: "bot_mine" })).toEqual({ mode: CompanionModes.ON, name: "Pi Box" })
  })

  it("should keep the thread's own companion when its root has no bot agent or is not loaded yet", () => {
    expect([summaryWithRoot({ agentBotId: null }), summaryWithRoot(undefined)]).toEqual([
      { mode: CompanionModes.ON, name: "Ariadne" },
      { mode: CompanionModes.ON, name: "Ariadne" },
    ])
  })
})
