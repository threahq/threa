import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { parseMarkdown } from "@threahq/prosemirror"
import { MemoPreviewList } from "./memo-preview-list"

function renderPreviews(contentMarkdown: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const contentJson = parseMarkdown(contentMarkdown)
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_dst"]}>
        <Routes>
          <Route path="/w/:workspaceId/s/:streamId" element={<MemoPreviewList contentJson={contentJson} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("MemoPreviewList", () => {
  it("opens a preview dialog linking to the memory explorer when a card is clicked", async () => {
    renderPreviews("[Auth rewrite](memo:memo_01ABC)")

    const card = document.querySelector('[data-type="memo-embed"]')
    await userEvent.click(card!.closest("button")!)

    // The dialog footer links through to the full memo in the memory explorer.
    const link = await screen.findByRole("link", { name: /open in memory/i })
    expect(link.getAttribute("href")).toBe("/w/ws_1/memory?memo=memo_01ABC")
  })

  it("de-duplicates repeated references to the same memo", () => {
    renderPreviews("[Auth rewrite](memo:memo_01ABC) ... again [Auth rewrite](memo:memo_01ABC)")
    expect(document.querySelectorAll('[data-type="memo-embed"]')).toHaveLength(1)
  })
})
