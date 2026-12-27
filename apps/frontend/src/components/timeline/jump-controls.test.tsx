import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as usePointerModule from "@/hooks/use-pointer"
import { JumpToLatestControl, UnreadJumpControl } from "./jump-controls"

afterEach(() => {
  vi.restoreAllMocks()
})

function renderUnread(coarse: boolean) {
  vi.spyOn(usePointerModule, "useCoarsePointer").mockReturnValue(coarse)
  const onJump = vi.fn()
  const onDismiss = vi.fn()
  const view = render(
    <UnreadJumpControl unreadCount={24} onJump={onJump} onDismiss={onDismiss} dismissLabel="Mark all read" />
  )
  return { ...view, onJump, onDismiss }
}

describe("UnreadJumpControl", () => {
  it.each([false, true])("jumps from the label and dismisses from the X (coarse=%s)", async (coarse) => {
    const user = userEvent.setup()
    const { onJump, onDismiss } = renderUnread(coarse)

    await user.click(screen.getByRole("button", { name: "24 unread" }))
    expect(onJump).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: "Mark all read" }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onJump).toHaveBeenCalledTimes(1)
  })

  it("should count in the caller's own word", () => {
    render(<UnreadJumpControl unreadCount={3} word="new" onJump={vi.fn()} onDismiss={vi.fn()} dismissLabel="Dismiss" />)
    expect(screen.getByRole("button", { name: "3 new" })).toBeInTheDocument()
  })

  it("joins label and X inside one pill on a fine pointer", () => {
    const { container } = renderUnread(false)
    const label = screen.getByRole("button", { name: "24 unread" })
    const dismiss = screen.getByRole("button", { name: "Mark all read" })

    expect(container.firstElementChild).toHaveAttribute("data-layout", "joined")
    expect(label.parentElement).toBe(dismiss.parentElement)
    expect(label.parentElement).toHaveClass("border")
  })

  it("splits label and X into two pills on a coarse pointer", () => {
    const { container } = renderUnread(true)
    const label = screen.getByRole("button", { name: "24 unread" })
    const dismiss = screen.getByRole("button", { name: "Mark all read" })

    expect(container.firstElementChild).toHaveAttribute("data-layout", "split")
    expect(label).toHaveClass("border")
    expect(dismiss).toHaveClass("border", "h-10", "w-10")
  })
})

describe("JumpToLatestControl", () => {
  it("jumps when clicked and sits above the composer", async () => {
    const user = userEvent.setup()
    const onJump = vi.fn()
    const { container } = render(<JumpToLatestControl onJump={onJump} composerHeightVar="--composer-height" />)

    await user.click(screen.getByRole("button", { name: "Jump to latest" }))
    expect(onJump).toHaveBeenCalledTimes(1)
    expect(container.firstElementChild).toHaveStyle({ bottom: "calc(var(--composer-height, 0px) + 0.5rem)" })
  })
})
