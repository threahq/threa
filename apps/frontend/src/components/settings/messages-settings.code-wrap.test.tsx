import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { CodeBlockWrap } from "@threahq/types"
import { MessagesSettings } from "./messages-settings"
import * as contextsModule from "@/contexts"

function mount(prefs: { codeBlockWrap?: CodeBlockWrap; codeBlockWrapOverrides?: Record<string, CodeBlockWrap> }) {
  const updatePreference = vi.fn()
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { ...prefs, accessibility: {} },
    updatePreference,
    updatePreferences: vi.fn(),
    isLoading: false,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  render(<MessagesSettings />)
  return { updatePreference }
}

async function openLanguages() {
  await userEvent.click(screen.getByRole("button", { name: /Per language/ }))
}

describe("MessagesSettings — code block wrapping", () => {
  beforeEach(() => vi.restoreAllMocks())
  afterEach(() => vi.restoreAllMocks())

  it("should default to scrolling and write the wrap choice", async () => {
    const { updatePreference } = mount({})
    const group = within(screen.getByRole("radiogroup", { name: "Long lines" }))
    expect(group.getByRole("radio", { name: "Scroll" })).toHaveAttribute("data-state", "checked")
    await userEvent.click(group.getByRole("radio", { name: "Wrap" }))
    expect(updatePreference).toHaveBeenCalledWith("codeBlockWrap", "wrap")
  })

  it("should add a language with the mode opposite to the global choice", async () => {
    const user = userEvent.setup()
    const { updatePreference } = mount({ codeBlockWrap: "scroll", codeBlockWrapOverrides: { sql: "wrap" } })
    await openLanguages()
    await user.click(screen.getByRole("combobox", { name: "Add a language" }))
    expect(screen.queryByRole("option", { name: "SQL" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("option", { name: "Python" }))
    expect(updatePreference).toHaveBeenCalledWith("codeBlockWrapOverrides", { sql: "wrap", python: "wrap" })
  })
})
