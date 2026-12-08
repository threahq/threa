import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { formatActionBinding } from "@/lib/keyboard-shortcuts"
import { KeyboardSettings } from "./keyboard-settings"
import * as contextsModule from "@/contexts"

const updatePreference = vi.fn()
const updateAccessibility = vi.fn()
const resetKeyboardShortcut = vi.fn()
const resetAllKeyboardShortcuts = vi.fn()

function mount(preferences: Record<string, unknown> = {}, onCaptureStateChange?: (capturing: boolean) => void) {
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: {
      keyboardShortcuts: {},
      messageSendMode: "enter",
      mobileInlineAttachments: true,
      accessibility: { composerActionSide: "right" },
      ...preferences,
    },
    updatePreference,
    updateAccessibility,
    resetKeyboardShortcut,
    resetAllKeyboardShortcuts,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  return render(<KeyboardSettings onCaptureStateChange={onCaptureStateChange} />)
}

function shortcutButton(label: string) {
  return screen.getByRole("button", { name: new RegExp(`^Change shortcut for ${label}[,.]`) })
}

const toggleSidebarName = `Change shortcut for Toggle sidebar, currently ${formatActionBinding("toggleSidebar", "mod+§")}`

describe("KeyboardSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updatePreference.mockReset()
    updateAccessibility.mockReset()
    resetKeyboardShortcut.mockReset()
    resetAllKeyboardShortcuts.mockReset()
  })

  it("saves a captured shortcut, announces it and keeps focus on the row's button", async () => {
    const user = userEvent.setup()
    mount()

    await user.click(shortcutButton("Toggle sidebar"))
    expect(screen.getByRole("status")).toHaveTextContent("Press the new keys for Toggle sidebar")
    expect(screen.getByText("Press the new keys. Esc cancels.")).toBeInTheDocument()

    let persist: () => void = () => undefined
    updatePreference.mockReturnValueOnce(new Promise<void>((resolve) => (persist = resolve)))
    fireEvent.keyDown(document, { key: "y", ctrlKey: true })
    const beforePersisted = screen.getByRole("status").textContent
    persist()

    expect(updatePreference).toHaveBeenCalledWith("keyboardShortcuts", { toggleSidebar: "mod+y" })
    expect(beforePersisted).not.toContain("is now")
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        `Toggle sidebar is now ${formatActionBinding("toggleSidebar", "mod+y")}.`
      )
    )
    expect(shortcutButton("Toggle sidebar")).toHaveFocus()
  })

  it("cancels capture on Escape without letting the key reach the settings window", async () => {
    const user = userEvent.setup()
    const onCaptureStateChange = vi.fn()
    const outerListener = vi.fn()
    document.addEventListener("keydown", outerListener)
    mount({}, onCaptureStateChange)

    await user.click(shortcutButton("Toggle sidebar"))
    expect(onCaptureStateChange).toHaveBeenLastCalledWith(true)
    fireEvent.keyDown(document.body, { key: "Escape" })
    fireEvent.keyDown(document.body, { key: "b", ctrlKey: true })
    document.removeEventListener("keydown", outerListener)

    expect(outerListener.mock.calls.map(([event]) => (event as KeyboardEvent).key)).toEqual(["b"])
    expect(onCaptureStateChange).toHaveBeenLastCalledWith(false)
    expect(updatePreference).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: toggleSidebarName })).toHaveFocus()
  })

  it("resolves a conflict from the keyboard alone and returns focus to the row", async () => {
    const user = userEvent.setup()
    mount()

    await user.click(shortcutButton("Toggle sidebar"))
    fireEvent.keyDown(document, { key: "b", ctrlKey: true })

    const conflict = `${formatActionBinding("formatBold", "mod+b")} is already used by Bold.`
    expect(screen.getByRole("status")).toHaveTextContent(conflict)
    expect(screen.getByRole("group", { name: /is already used by Bold/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Move to Toggle sidebar" })).toHaveFocus()

    await user.keyboard("{Shift>}{Tab}{/Shift}")
    expect(screen.getByRole("button", { name: "Keep for Bold" })).toHaveFocus()
    await user.keyboard("{Tab}{Enter}")

    expect(updatePreference).toHaveBeenCalledTimes(1)
    expect(updatePreference).toHaveBeenCalledWith("keyboardShortcuts", { formatBold: "none", toggleSidebar: "mod+b" })
    expect(shortcutButton("Toggle sidebar")).toHaveFocus()
  })

  it("resets one shortcut by name, or all of them", async () => {
    const user = userEvent.setup()
    mount({ keyboardShortcuts: { toggleSidebar: "mod+y" } })

    await user.click(screen.getByRole("button", { name: "Reset Toggle sidebar to default" }))
    await user.click(screen.getByRole("button", { name: "Reset to defaults" }))

    expect(resetKeyboardShortcut).toHaveBeenCalledWith("toggleSidebar")
    expect(resetAllKeyboardShortcuts).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("All shortcuts reset to their defaults."))
  })

  it("filters shortcuts by name or keys, and down to the changed ones", async () => {
    const user = userEvent.setup()
    mount({ keyboardShortcuts: { toggleSidebar: "mod+y" } })
    const filter = screen.getByRole("searchbox", { name: "Filter shortcuts" })

    await user.type(filter, "sidebar")
    const byName = screen.queryByRole("button", { name: /^Change shortcut for Bold,/ })
    const sidebarShown = screen.getByRole("button", { name: /^Change shortcut for Toggle sidebar,/ }) !== null
    await user.clear(filter)
    await user.type(filter, "zzzz")
    const empty = screen.getByText("No shortcuts match.") !== null
    await user.clear(filter)
    await user.click(screen.getByRole("button", { name: "Changed (1)" }))

    expect({
      byName,
      sidebarShown,
      empty,
      changedOnly: screen
        .getAllByRole("button", { name: /^Change shortcut for / })
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    }).toEqual({
      byName: null,
      sidebarShown: true,
      empty: true,
      changedOnly: [expect.stringMatching(/^Change shortcut for Toggle sidebar,/)],
    })
  })
})
