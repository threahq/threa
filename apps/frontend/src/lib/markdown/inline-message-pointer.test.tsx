import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { db } from "@/db"
import * as workspaceStore from "@/stores/workspace-store"
import * as currentUserModule from "@/hooks/use-current-workspace-user-id"

function renderMarkdown(content: string, route = "/w/ws_1/s/stream_here") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/w/:workspaceId/s/:streamId" element={<MarkdownContent content={content} />} />
          <Route path="/outside" element={<MarkdownContent content={content} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("MarkdownContent inline message pointers", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(currentUserModule, "useCurrentWorkspaceUserId").mockReturnValue("user_viewer")
    vi.spyOn(workspaceStore, "useWorkspaceStreams").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceUsers").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceDmPeers").mockReturnValue([])
  })

  afterEach(async () => {
    await db.events.clear()
  })

  it("should navigate an inline shared-message pointer while preserving its author label", () => {
    renderMarkdown("See [Ariadne](shared-message:stream_src/msg_abc) for context.")

    expect(screen.getByRole("link", { name: "Ariadne" })).toHaveAttribute("href", "/w/ws_1/s/stream_src?m=msg_abc")
    expect(document.querySelector('[data-type="shared-message"]')).toBeNull()
  })

  it("should navigate an inline quote pointer while preserving its label", () => {
    renderMarkdown("Revisit [the original answer](quote:stream_src/msg_abc/usr_1/user?v=3&r=2-8).")

    expect(screen.getByRole("link", { name: "the original answer" })).toHaveAttribute(
      "href",
      "/w/ws_1/s/stream_src?m=msg_abc"
    )
  })

  it("should render an inline private quote pointer as plain text when its source was unreadable at send", () => {
    renderMarkdown("Revisit [Private quote](quote:stream_src/msg_abc?private=1).")

    expect(screen.queryByRole("link", { name: "Private quote" })).toBeNull()
    expect(screen.getByText("Private quote").tagName).toBe("SPAN")
  })

  it("should not navigate a pointer whose segments are not id-shaped", () => {
    renderMarkdown("See [thing](shared-message:foo/bar) here.")

    // Inert text, not a navigable chip and not the dead custom-protocol anchor
    // the external branch would otherwise render.
    expect(document.querySelector('[data-type="shared-message"]')).toBeNull()
    const anchor = screen.queryByRole("link", { name: "thing" })
    expect(anchor).toBeNull()
    expect(screen.getByText("thing").tagName).toBe("SPAN")
  })
})
