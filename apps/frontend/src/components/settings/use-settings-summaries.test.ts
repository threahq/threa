import { describe, expect, it } from "vitest"
import { DEFAULT_USER_PREFERENCES, DEFAULT_WORK_SCHEDULE, type UserPreferences } from "@threahq/types"
import { getCallPrefs } from "@/stores/call-prefs-store"
import { summarizeSettings, type SettingsSummaryInput } from "./use-settings-summaries"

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
