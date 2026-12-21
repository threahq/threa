import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { InlineEdit } from "./inline-edit"

function Title({ onCommit }: { onCommit: (value: string) => void }) {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <InlineEdit value="Ideas" editing={editing} onEditingChange={setEditing} onCommit={onCommit} label="Name">
        <h1>Ideas</h1>
      </InlineEdit>
      <button type="button">Elsewhere</button>
    </>
  )
}

async function startEditing() {
  const user = userEvent.setup()
  const onCommit = vi.fn()
  render(<Title onCommit={onCommit} />)
  await user.click(screen.getByRole("heading", { name: "Ideas" }))
  const input = screen.getByRole("textbox", { name: "Name" })
  expect(input).toHaveFocus()
  expect(input).toHaveValue("Ideas")
  return { user, onCommit, input }
}

describe("InlineEdit", () => {
  it("turns the clicked title into the input and saves once on Enter", async () => {
    const { user, onCommit, input } = await startEditing()
    await user.clear(input)
    await user.type(input, "  Roadmap  {Enter}")

    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith("Roadmap")
    expect(screen.queryByRole("textbox")).toBeNull()
  })

  it("saves when focus leaves", async () => {
    const { user, onCommit, input } = await startEditing()
    await user.type(input, " v2")
    await user.click(screen.getByRole("button", { name: "Elsewhere" }))

    expect(onCommit).toHaveBeenCalledWith("Ideas v2")
  })

  it("discards the edit on Escape", async () => {
    const { user, onCommit, input } = await startEditing()
    await user.type(input, " v2{Escape}")

    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByRole("heading", { name: "Ideas" })).toBeInTheDocument()
  })

  it("does not save an empty or unchanged name", async () => {
    const { user, onCommit } = await startEditing()
    await user.keyboard("{Enter}")
    await user.click(screen.getByRole("heading", { name: "Ideas" }))
    await user.clear(screen.getByRole("textbox", { name: "Name" }))
    await user.keyboard("{Enter}")

    expect(screen.queryByRole("textbox")).toBeNull()
    expect(onCommit).not.toHaveBeenCalled()
  })
})
