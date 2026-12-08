import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { type LinkPreviewLimit } from "@threahq/types"
import * as contexts from "@/contexts"
import { LinkPreviewSettings } from "./link-preview-settings"

const updatePreferences = vi.fn().mockResolvedValue(undefined)

function mockPreferences(
  linkPreviewOpenCount: LinkPreviewLimit,
  linkPreviewTypeOverrides: Record<string, LinkPreviewLimit> = {}
) {
  vi.spyOn(contexts, "usePreferences").mockReturnValue({
    preferences: { linkPreviewDefault: "open", linkPreviewOpenCount, linkPreviewTypeOverrides },
    updatePreferences,
    isLoading: false,
  } as unknown as ReturnType<typeof contexts.usePreferences>)
}

async function choose(user: ReturnType<typeof userEvent.setup>, group: string, option: string) {
  if (group === "Previews to expand") {
    await user.click(within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name: option }))
    return
  }
  if (!screen.queryByRole("combobox", { name: group })) {
    await user.click(screen.getByRole("button", { name: /By link type/ }))
  }
  await user.click(screen.getByRole("combobox", { name: group }))
  await user.click(screen.getByRole("option", { name: option }))
}

const countInput = () => screen.getByRole("spinbutton", { name: "Previews to expand, how many" })

beforeEach(() => {
  vi.restoreAllMocks()
  updatePreferences.mockClear()
  mockPreferences(3)
})

describe("LinkPreviewSettings", () => {
  it("should save none without replacing the last positive count", async () => {
    const user = userEvent.setup()
    render(<LinkPreviewSettings />)
    await choose(user, "Previews to expand", "None")
    expect(updatePreferences.mock.calls).toEqual([[{ linkPreviewDefault: "collapsed" }]])
  })

  it("should atomically enable and save arbitrary positive counts", async () => {
    const user = userEvent.setup()
    render(<LinkPreviewSettings />)
    await user.clear(countInput())
    await user.type(countInput(), "123{Enter}")
    expect(updatePreferences).toHaveBeenCalledWith({ linkPreviewDefault: "open", linkPreviewOpenCount: 123 })
  })

  it("should reject blank and fractional drafts without saving", async () => {
    const user = userEvent.setup()
    render(<LinkPreviewSettings />)
    await user.clear(countInput())
    await user.keyboard("{Enter}")
    expect(screen.getByRole("alert")).toBeVisible()
    await user.type(countInput(), "1.5{Enter}")
    expect(screen.getByRole("alert")).toBeVisible()
    expect(updatePreferences).not.toHaveBeenCalled()
  })

  it("should restore the last positive draft when leaving all", async () => {
    const user = userEvent.setup()
    const { rerender } = render(<LinkPreviewSettings />)
    await user.clear(countInput())
    await user.type(countInput(), "7{Enter}")
    await choose(user, "Previews to expand", "All")

    mockPreferences("all")
    rerender(<LinkPreviewSettings />)
    updatePreferences.mockClear()

    await choose(user, "Previews to expand", "First")
    expect(updatePreferences).toHaveBeenCalledWith({ linkPreviewDefault: "open", linkPreviewOpenCount: 7 })
  })

  it("should remove a type override when same as default is selected", async () => {
    mockPreferences(3, { image: 0, website: 12 })
    const user = userEvent.setup()
    render(<LinkPreviewSettings />)
    await choose(user, "Images previews", "Default")
    expect(updatePreferences).toHaveBeenCalledWith({ linkPreviewTypeOverrides: { website: 12 } })
  })
})
