import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DeleteMessageDialog } from "./delete-message-dialog"

describe("DeleteMessageDialog", () => {
  it("should confirm deletion when Enter is pressed without tabbing", async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()

    render(<DeleteMessageDialog open={true} onOpenChange={vi.fn()} onConfirm={onConfirm} isDeleting={false} />)

    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus()
    await user.keyboard("{Enter}")

    expect(onConfirm).toHaveBeenCalledOnce()
  })
})
