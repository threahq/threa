import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { SnippetEditorDialog } from "./snippet-editor-dialog"
import * as useMobileModule from "@/hooks/use-mobile"

beforeEach(() => {
  vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
})

afterEach(() => vi.restoreAllMocks())

describe("SnippetEditorDialog", () => {
  it("overrides a wrong sniff via the format select, rewriting the extension", async () => {
    const user = userEvent.setup()
    render(
      <SnippetEditorDialog
        open
        onOpenChange={() => {}}
        initialText="id,name\n1,ada"
        defaultFilename="snippet-1.txt"
        onSave={() => {}}
      />
    )

    await user.click(screen.getByRole("combobox", { name: "Snippet format" }))
    await user.click(await screen.findByRole("option", { name: "CSV" }))

    expect((screen.getByLabelText("Snippet filename") as HTMLInputElement).value).toBe("snippet-1.csv")
    expect(screen.getByRole("combobox", { name: "Snippet format" }).textContent).toContain("CSV")
  })

  it("saves the edited text and filename", () => {
    const onSave = vi.fn()
    render(
      <SnippetEditorDialog
        open
        onOpenChange={() => {}}
        initialText="original"
        defaultFilename="snippet-1.txt"
        onSave={onSave}
      />
    )

    fireEvent.change(screen.getByLabelText("Snippet contents"), { target: { value: "edited body" } })
    fireEvent.change(screen.getByLabelText("Snippet filename"), { target: { value: "  query.sql  " } })
    fireEvent.click(screen.getByRole("button", { name: "Attach snippet" }))

    expect(onSave).toHaveBeenCalledWith({ text: "edited body", filename: "query.sql" })
  })

  it("disables save when the body or filename is empty", () => {
    render(<SnippetEditorDialog open onOpenChange={() => {}} initialText="" defaultFilename="" onSave={() => {}} />)
    expect((screen.getByRole("button", { name: "Attach snippet" }) as HTMLButtonElement).disabled).toBe(true)
  })
})
