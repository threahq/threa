import { describe, expect, it } from "vitest"
import { SETTINGS_TABS, StreamTypes } from "@threahq/types"
import { searchSettings, relatedSetting, streamSettingsTabs, type SettingsVisibility } from "./settings-registry"

const everything: SettingsVisibility = { tabs: SETTINGS_TABS, hidden: new Set() }

function topIds(query: string, context?: Parameters<typeof searchSettings>[2]): string[] {
  return searchSettings(query, everything, context)
    .slice(0, 3)
    .map((result) => result.id)
}

describe("searchSettings", () => {
  it.each([
    ["why does only the first link show a preview", "link-preview-count"],
    ["why did my stream disappear from the inbox", "settling"],
    ["keep asides in the inbox", "aside-settling"],
    ["rename workspace", "workspace-name"],
    ["tiemzone", "timezone"],
    ["encryption fingerprint", "encryption-passkeys"],
  ])("%s → %s in the top 3", (query, expected) => {
    expect(topIds(query)).toContain(expected)
  })

  it("ranks the setting the whole query names first", () => {
    expect(topIds("theme")[0]).toBe("theme")
    expect(topIds("pronouns")[0]).toBe("pronouns")
  })

  it("answers a task sentence with what it names, not its section neighbours or filler-word matches", () => {
    expect(searchSettings("rename workspace", everything).map((result) => result.id)).toEqual(["workspace-name"])
    const inbox = searchSettings("why did my stream disappear from the inbox", everything).map((result) => result.id)
    expect(inbox[0]).toBe("settling")
    expect(inbox).not.toContain("label-move")
  })

  it("finds a shortcut by the chord bound to it now or by default, however it is written", () => {
    expect(topIds("change bold from cmd+b to cmd+f")[0]).toBe("shortcut-formatBold")
    expect(topIds("ctrl+b")[0]).toBe("shortcut-formatBold")
    expect(topIds("⌘b")[0]).toBe("shortcut-formatBold")
    expect(topIds("cmd+j", { shortcutBindings: { formatBold: "mod+j" } })[0]).toBe("shortcut-formatBold")
  })

  it.each(["the weather is nice this weekend", "how do I bake bread"])("finds nothing for %s", (query) => {
    expect(searchSettings(query, everything)).toEqual([])
  })

  it("offers this stream's settings with a stream in context, and any stream's without one", () => {
    expect(topIds("mute channel")).not.toContain("stream-notifications")
    expect(
      searchSettings("mute channel", everything, { anyStreamTabs: ["general", "companion", "members"] })[0]
    ).toMatchObject({ id: "stream-notifications", needsStream: true, target: { kind: "stream", tab: "general" } })
    expect(
      searchSettings("share with another workspace", everything, { anyStreamTabs: ["general"] }).map((r) => r.id)
    ).not.toContain("stream-connect")
    const stream = {
      type: StreamTypes.CHANNEL,
      tabs: streamSettingsTabs({ type: "channel", parentStreamId: null }, false),
    }
    expect(topIds("mute channel", { stream })[0]).toBe("stream-notifications")
    expect(searchSettings("mute channel", everything, { stream })[0]).toMatchObject({
      scope: "stream",
      target: { kind: "stream", tab: "general", anchor: "stream-notifications" },
      path: ["General", "Your notifications"],
    })
  })

  it("skips tabs and settings the viewer can't see", () => {
    const visibility: SettingsVisibility = {
      tabs: SETTINGS_TABS.filter((tab) => tab !== "workspace"),
      hidden: new Set(["theme"]),
    }
    const ids = searchSettings("rename workspace dark", visibility).map((r) => r.id)
    expect(ids).not.toContain("workspace-name")
    expect(ids).not.toContain("theme")
  })
})

describe("registry", () => {
  it("pairs each personal setting with its workspace twin, both ways, and links a dependent setting to its owner", () => {
    expect(
      (["working-hours", "default-working-hours", "steering-words", "quiet-hours", "theme"] as const).map((id) =>
        relatedSetting(id)
      )
    ).toEqual(["default-working-hours", "working-hours", "shared-steering-words", "working-hours", null])
  })
})
