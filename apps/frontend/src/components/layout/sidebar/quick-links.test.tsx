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
        boardHref="/w/workspace_1/board"
        isBoardPage={false}
        boardUnreadStreamCount={0}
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

    expect(screen.queryByText("Labels")).not.toBeInTheDocument()
    const rendered = screen.getAllByRole("link").map((l) => l.textContent)
    expect(rendered).toEqual(["Activity", "Drafts"])
    expect(screen.getByRole("button", { name: /1 more/i })).toBeInTheDocument()
  })

  it("renders a 'show when active' link in the main list only when it carries a signal", () => {
    stubSidebar("open")
    const { rerender } = renderQuickLinks({ quickLinks: [{ key: "drafts", visibility: "active" }], draftCount: 0 })
    expect(screen.queryByText("Drafts")).not.toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <SidebarQuickLinks
          workspaceId="workspace_1"
          quickLinks={[{ key: "drafts", visibility: "active" }]}
          boardHref="/w/workspace_1/board"
          isBoardPage={false}
          boardUnreadStreamCount={0}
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

    expect(screen.getByText("Files")).toBeInTheDocument()
    expect(screen.queryByText("Drafts")).not.toBeInTheDocument()
    expect(screen.queryByText("Saved")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /2 more/i })).toBeInTheDocument()
  })

  it("should lead with Board, pointing at the last board location and counting unread streams", () => {
    stubSidebar("open")
    renderQuickLinks({ boardHref: "/w/workspace_1/board?lens=mine&in=stream_1", boardUnreadStreamCount: 4 })

    const board = screen.getAllByRole("link")[0]
    expect({
      text: board.textContent,
      href: board.getAttribute("href"),
      current: board.getAttribute("aria-current"),
    }).toEqual({ text: "Board(4)", href: "/w/workspace_1/board?lens=mine&in=stream_1", current: null })
  })

  it("should mark Board as the current page on the board", () => {
    stubSidebar("open")
    renderQuickLinks({ isBoardPage: true })

    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "page")
  })

  it("should show a 'show when active' Board link only while a stream is unread", () => {
    stubSidebar("open", "collapsed")
    const quickLinks = [
      { key: "board", visibility: "active" },
      { key: "files", visibility: "show" },
    ] as const
    const { rerender } = renderQuickLinks({ quickLinks: [...quickLinks], boardUnreadStreamCount: 0 })
    const quiet = screen.getAllByRole("link").map((l) => l.textContent)

    rerender(
      <MemoryRouter>
        <SidebarQuickLinks
          workspaceId="workspace_1"
          quickLinks={[...quickLinks]}
          boardHref="/w/workspace_1/board"
          isBoardPage={false}
          boardUnreadStreamCount={2}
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
        />
      </MemoryRouter>
    )

    expect({ quiet, active: screen.getAllByRole("link").map((l) => l.textContent) }).toEqual({
      quiet: ["Files"],
      active: ["Board(2)", "Files"],
    })
  })

  it("shows an aggregate unread badge on the collapsed header when activity is unread", () => {
    stubSidebar("collapsed")
    renderQuickLinks({ unreadActivityCount: 3 })

    expect(screen.getByText("3")).toBeInTheDocument()
  })
})
