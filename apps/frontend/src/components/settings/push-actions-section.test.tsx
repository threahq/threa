import type { ComponentProps } from "react"
import { spyOnExport } from "@/test/spy"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { PrefNotificationLevel, PushAction } from "@threahq/types"
import type { PushDeviceState } from "@/hooks/push-device-state"
import { PushActionsSection, assignSlot } from "./push-actions-section"
import * as contextsModule from "@/contexts"
import * as authModule from "@/auth"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as reactionEmojiPickerModule from "@/components/timeline/reaction-emoji-picker"

const WS = "ws_1"

function stubNotification(maxActions: number | undefined) {
  if (maxActions === undefined) {
    Reflect.deleteProperty(globalThis, "Notification")
    return
  }
  Object.defineProperty(globalThis, "Notification", { value: { maxActions }, configurable: true, writable: true })
}

function mount(
  prefs: { pushActions?: PushAction[]; pushReminderMinutes?: number; pushQuickReaction?: string },
  { level = "all", pushDevice = "on" }: { level?: PrefNotificationLevel; pushDevice?: PushDeviceState } = {}
) {
  const updatePreference = vi.fn()
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { ...prefs, accessibility: {} },
    updatePreference,
    updatePreferences: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(authModule, "useAuth").mockReturnValue({ user: { id: "workos_1" } } as unknown as ReturnType<
    typeof authModule.useAuth
  >)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
    { id: "usr_1", workosUserId: "workos_1", name: "Kris", avatarUrl: "avatars/ws_1/usr_1/1700" },
  ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
  spyOnExport(reactionEmojiPickerModule, "ReactionEmojiPicker").mockReturnValue((({
    onSelect,
    trigger,
  }: ComponentProps<typeof reactionEmojiPickerModule.ReactionEmojiPicker>) => (
    <div>
      {trigger}
      <button type="button" onClick={() => onSelect("🎉")}>
        choose party
      </button>
    </div>
  )) as unknown as typeof reactionEmojiPickerModule.ReactionEmojiPicker)
  render(<PushActionsSection workspaceId={WS} level={level} pushDevice={pushDevice} />)
  return { updatePreference }
}

function previewButtons(): string[] {
  const preview = screen.getByLabelText("Notification preview")
  return within(preview)
    .getAllByRole("listitem")
    .map((node) => node.textContent ?? "")
}

/** The row while the buttons can't show: its trigger's state and name, and the controls still reachable. */
function unavailableRow() {
  const trigger = screen.getByRole("button", { name: /^Notification buttons/ })
  return {
    disabled: trigger.getAttribute("aria-disabled"),
    expanded: trigger.getAttribute("aria-expanded"),
    name: trigger.textContent,
    selects: screen.queryAllByRole("combobox").length,
  }
}

describe("PushActionsSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    stubNotification(2)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    stubNotification(undefined)
  })

  it("writes the second slot as React and previews the chosen emoji", async () => {
    const user = userEvent.setup()
    const { updatePreference } = mount({ pushActions: ["mark_read", "react"], pushQuickReaction: "🚀" })
    expect(previewButtons()).toEqual(["Mark read", "🚀"])
    await user.click(screen.getByRole("combobox", { name: "First button" }))
    await user.click(await screen.findByRole("option", { name: "Remind me" }))
    expect(updatePreference).toHaveBeenCalledWith("pushActions", ["remind", "react"])
  })

  it("writes the picked reminder duration in minutes", async () => {
    const user = userEvent.setup()
    const { updatePreference } = mount({ pushReminderMinutes: 180 })
    expect(screen.getByRole("combobox", { name: "Remind me after" })).toHaveTextContent("3 hours")
    await user.click(screen.getByRole("combobox", { name: "Remind me after" }))
    await user.click(await screen.findByRole("option", { name: "1 day" }))
    expect(updatePreference).toHaveBeenCalledWith("pushReminderMinutes", 24 * 60)
  })
})

describe("assignSlot", () => {
  it("moves an action between slots instead of repeating it", () => {
    expect(assignSlot(["mark_read", "remind"], 1, "mark_read")).toEqual(["mark_read"])
    expect(assignSlot(["mark_read", "remind"], 0, "remind")).toEqual(["remind"])
    expect(assignSlot(["mark_read"], 1, "react")).toEqual(["mark_read", "react"])
    expect(assignSlot(["mark_read", "remind"], 0, null)).toEqual(["remind"])
  })

  it("should stay editable with push off on this device, since the buttons sync to the others", async () => {
    stubNotification(2)
    const user = userEvent.setup()
    const { updatePreference } = mount({}, { pushDevice: "blocked" })
    const row = unavailableRow()
    await user.click(screen.getByRole("combobox", { name: "First button" }))
    await user.click(await screen.findByRole("option", { name: "React" }))

    expect({
      row,
      note: screen.getByText(/Quick actions on a notification/).textContent,
      writes: updatePreference.mock.calls,
    }).toEqual({
      row: { disabled: null, expanded: "true", name: "Notification buttonsMark read, Remind me", selects: 3 },
      note: "Quick actions on a notification. Shown once “Push on this device” is on.",
      writes: [["pushActions", ["react", "remind"]]],
    })
  })
})
