import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { CollapsedComposerBar } from "./collapsed-composer-bar"
import type { ScopeDraftPreview } from "@/hooks"

describe("CollapsedComposerBar", () => {
  it("shows the draft's first line with the pencil marker instead of the placeholder", () => {
    const draft: ScopeDraftPreview = {
      draftId: "draft_1",
      preview: "half-written thought",
      attachmentCount: 0,
      isCheckedOut: true,
    }
    render(<CollapsedComposerBar draft={draft} placeholder="Write a reply…" onClick={vi.fn()} />)

    expect(screen.getByText("half-written thought")).toBeTruthy()
    expect(screen.getByLabelText("Unsent draft")).toBeTruthy()
    expect(screen.queryByText("Write a reply…")).toBeNull()
  })
})
