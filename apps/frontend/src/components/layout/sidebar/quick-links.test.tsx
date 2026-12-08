import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { render, screen } from "@/test"
import { DEFAULT_QUICK_LINKS } from "@threahq/types"
import * as Contexts from "@/contexts"
import type { CollapseState } from "@/contexts"
import { SidebarQuickLinks } from "./quick-links"

type SidebarValue = ReturnType<typeof Contexts.useSidebar>

function stubSidebar(
  quickLinksState: CollapseState = "open",
  moreState: CollapseState = "collapsed"
): { toggleSectionState: ReturnType<typeof vi.fn> } {
  const toggleSectionState = vi.fn()
  const value = {
    collapseOnMobile: vi.fn(),
    getSectionState: (section: string, defaultState: CollapseState = "open") => {
      if (section === "quick-links") return quickLinksState
      if (section === "quick-links:more") return moreState
      return defaultState
    },
    toggleSectionState,
  } as unknown as SidebarValue
  vi.spyOn(Contexts, "useSidebar").mockReturnValue(value)
  return { toggleSectionState }
}

function renderQuickLinks(props: Partial<Parameters<typeof SidebarQuickLinks>[0]> = {}) {
  return render(
    <MemoryRouter>
      <SidebarQuickLinks
        workspaceId="workspace_1"
        quickLinks={DEFAULT_QUICK_LINKS}
        isDraftsPage={false}
        draftCount={0}
        isSavedPage={false}
        savedCount={0}
        isScheduledPage={false}
        scheduledCount={0}
        isActivityPage={false}
        isMemoryPage={false}
        isFilesPage={false}
        isDocsPage={false}
        isAgendaPage={false}
        isLabelsPage={false}
        isStreamsPage={false}
        unreadActivityCount={0}
        {...props}
      />
    </MemoryRouter>
  )
}

describe("SidebarQuickLinks", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps hidden links out of the main list and honors the configured order", () => {
    stubSidebar("open", "collapsed")
    renderQuickLinks({
      quickLinks: [
        { key: "activity", visibility: "show" },
        { key: "labels", visibility: "hidden" },
        { key: "drafts", visibility: "show" },
      ],
    })

    // Hidden link is tucked under the collapsed fold, not in the main list; the
    // shown links render in the order given.
    expect(screen.queryByText("Labels")).not.toBeInTheDocument()
    const rendered = screen.getAllByRole("link").map((l) => l.textContent)
    expect(rendered).toEqual(["Activity", "Drafts"])
    expect(screen.getByRole("button", { name: /1 more/i })).toBeInTheDocument()
  })

  it("renders a 'show when active' link in the main list only when it carries a signal", () => {
    stubSidebar("open")
    // Drafts is "active" — tucked under the collapsed fold with no count, then
    // promoted into the main list once a draft exists.
    const { rerender } = renderQuickLinks({ quickLinks: [{ key: "drafts", visibility: "active" }], draftCount: 0 })
    expect(screen.queryByText("Drafts")).not.toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <SidebarQuickLinks
          workspaceId="workspace_1"
          quickLinks={[{ key: "drafts", visibility: "active" }]}
          isDraftsPage={false}
          draftCount={3}
          isSavedPage={false}
          savedCount={0}
          isScheduledPage={false}
          scheduledCount={0}
          isActivityPage={false}
          isMemoryPage={false}
          isFilesPage={false}
          isDocsPage={false}
          isAgendaPage={false}
          isLabelsPage={false}
          isStreamsPage={false}
          unreadActivityCount={0}
        />
      </MemoryRouter>
    )
    expect(screen.getByText("Drafts")).toBeInTheDocument()
  })

  it("folds hidden and quiet 'active' links together in configured order", () => {
    stubSidebar("open", "open")
    renderQuickLinks({
      quickLinks: [
        { key: "files", visibility: "show" },
        { key: "labels", visibility: "hidden" },
        { key: "drafts", visibility: "active" },
      ],
      draftCount: 0,
    })

    // Files (show) leads the main list; the hidden and quiet-active links fall
    // under the fold in their configured order.
    const rendered = screen.getAllByRole("link").map((l) => l.textContent)
    expect(rendered).toEqual(["Files", "Labels", "Drafts"])
  })

  it("tucks quiet 'show when active' links under a collapsed 'more' fold", () => {
    stubSidebar("open", "collapsed")
    renderQuickLinks({
      quickLinks: [
        { key: "files", visibility: "show" },
        { key: "drafts", visibility: "active" },
        { key: "saved", visibility: "active" },
      ],
      draftCount: 0,
      savedCount: 0,
    })

    // The always-on link shows; the two quiet ones hide behind the fold.
    expect(screen.getByText("Files")).toBeInTheDocument()
    expect(screen.queryByText("Drafts")).not.toBeInTheDocument()
    expect(screen.queryByText("Saved")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /2 more/i })).toBeInTheDocument()
  })

  it("shows an aggregate unread badge on the collapsed header when activity is unread", () => {
    stubSidebar("collapsed")
    renderQuickLinks({ unreadActivityCount: 3 })

    // The "3" is rendered inside the aggregate badge on the collapsed header.
    expect(screen.getByText("3")).toBeInTheDocument()
  })
})
