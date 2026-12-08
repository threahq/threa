import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { VisibilityPicker } from "./visibility-picker"

describe("VisibilityPicker", () => {
  it("should emit guest_public when Open to guests is chosen", async () => {
    const onChange = vi.fn()
    render(<VisibilityPicker value="public" onChange={onChange} />)
    await userEvent.click(screen.getByRole("button", { name: /Open to guests/ }))
    expect(onChange).toHaveBeenCalledWith("guest_public")
  })
})
