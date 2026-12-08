import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { render, screen, userEvent } from "@/test"
import type { BoardView } from "@threahq/types"
import * as Contexts from "@/contexts"
import * as BoardViewsHooks from "@/hooks/use-board-views"
import * as ConversationsHooks from "@/hooks/use-conversations"
import * as WorkspaceStore from "@/stores/workspace-store"
import * as BoardExclusions from "@/stores/board-exclusions-store"
import * as InputMode from "@/hooks/use-input-mode"
import { BoardModeBlock } from "./board-mode-block"

const WS = "workspace_1"

function view(over: Partial<BoardView> = {}): BoardView {
  return {
    id: "boardview_1",
    name: "Design work",
    baseLens: "mine",
    scopeStreamIds: ["stream_1"],
    scopeStreamTypes: [],
    scopeLabelIds: [],
    excludeStreamIds: [],
    excludeStreamTypes: [],
    excludeLabelIds: [],
    sortOrder: 0,
    ...over,
  }
}

interface Mocks {
  updatePreferences: ReturnType<typeof vi.fn>
  update: { mutate: ReturnType<typeof vi.fn> }
  remove: { mutate: ReturnType<typeof vi.fn> }
}

/** Stub the ambient hooks the block reads: sidebar (collapseOnMobile), the
 *  board-views query, the board home, the preferences (home lens + writer), the
 *  view mutations, and the filter-group's workspace stores + mute mutations. */
function stub(
  opts: {
    views?: BoardView[]
    homeView?: BoardView | null
    boardDefaultLens?: string | null
  } = {}
): Mocks {
  const updatePreferences = vi.fn()
  const update = { mutate: vi.fn() }
  const remove = { mutate: vi.fn() }

  vi.spyOn(Contexts, "useSidebar").mockReturnValue({
    collapseOnMobile: vi.fn(),
    registerOpenMenu: vi.fn(() => () => {}),
  } as unknown as ReturnType<typeof Contexts.useSidebar>)
  vi.spyOn(Contexts, "usePreferencesOptional").mockReturnValue(
    opts.boardDefaultLens === undefined
      ? null
      : ({ preferences: { boardDefaultLens: opts.boardDefaultLens }, updatePreferences } as unknown as ReturnType<
          typeof Contexts.usePreferencesOptional
        >)
  )
  vi.spyOn(BoardViewsHooks, "useBoardViews").mockReturnValue({
    data: opts.views ?? [],
  } as unknown as ReturnType<typeof BoardViewsHooks.useBoardViews>)
  vi.spyOn(BoardViewsHooks, "useBoardHome").mockReturnValue({
    view: opts.homeView ?? null,
  })
  vi.spyOn(BoardViewsHooks, "useUpdateBoardView").mockReturnValue(
    update as unknown as ReturnType<typeof BoardViewsHooks.useUpdateBoardView>
  )
  vi.spyOn(BoardViewsHooks, "useDeleteBoardView").mockReturnValue(
    remove as unknown as ReturnType<typeof BoardViewsHooks.useDeleteBoardView>
  )

  vi.spyOn(InputMode, "useInputMode").mockReturnValue("mouse")
  vi.spyOn(ConversationsHooks, "useMuteStream").mockReturnValue({ mutate: vi.fn() } as never)
  vi.spyOn(ConversationsHooks, "useUnmuteStream").mockReturnValue({ mutate: vi.fn() } as never)
  vi.spyOn(WorkspaceStore, "useWorkspaceStreams").mockReturnValue([] as never)
  vi.spyOn(WorkspaceStore, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(WorkspaceStore, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(WorkspaceStore, "useWorkspaceLabels").mockReturnValue([] as never)
  vi.spyOn(BoardExclusions, "useBoardMutedStreamIds").mockReturnValue(new Set())

  return { updatePreferences, update, remove }
}

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>
}

function currentLoc(): string {
  return screen.getByTestId("loc").textContent ?? ""
}

function mountAt(path: string, props: Partial<Parameters<typeof BoardModeBlock>[0]> = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <BoardModeBlock workspaceId={WS} unreadStreamCount={0} {...props} />
    </MemoryRouter>
  )
}

function hrefOf(name: RegExp | string): string {
  return screen.getByRole("link", { name }).getAttribute("href") ?? ""
}

beforeEach(() => {
  localStorage.clear()
  // Radix menus/popovers need these in jsdom (they aren't implemented there).
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.restoreAllMocks())

describe("BoardModeBlock", () => {
  it("carries the current filters across every lens link", () => {
    stub()
    mountAt(`/w/${WS}/board?lens=mine&in=stream_1&label=label_a`)

    const mine = new URL(hrefOf("Mine"), "http://x")
    expect(mine.pathname).toBe(`/w/${WS}/board`)
    expect(mine.searchParams.get("lens")).toBe("mine")
    expect(mine.searchParams.get("in")).toBe("stream_1")
  })

  it("the All lens clears every filter while keeping unrelated URL state", () => {
    stub()
    mountAt(`/w/${WS}/board?lens=mine&in=stream_1&label=label_a&unread=true&archived=true&panel=p_1`)

    const all = new URL(hrefOf("All"), "http://x")
    expect(all.pathname).toBe(`/w/${WS}/board`)
    expect(all.searchParams.get("lens")).toBe("all")
    expect(all.searchParams.get("in")).toBeNull()
    expect(all.searchParams.get("label")).toBeNull()
    expect(all.searchParams.get("unread")).toBeNull()
    expect(all.searchParams.get("archived")).toBeNull()
    expect(all.searchParams.get("panel")).toBe("p_1")
  })

  it("lists saved views in sortOrder, linking each to its canonical URL", () => {
    stub({
      views: [view({ id: "v_b", name: "Second", sortOrder: 2 }), view({ id: "v_a", name: "First", sortOrder: 1 })],
    })
    mountAt(`/w/${WS}/board`)

    expect(screen.getByText("Views")).toBeInTheDocument()
    const rendered = screen
      .getAllByRole("link")
      .map((l) => l.textContent)
      .filter((t) => t === "First" || t === "Second")
    expect(rendered).toEqual(["First", "Second"])
    expect(hrefOf("First")).toContain(`/w/${WS}/board?lens=mine`)
  })

  it("the Unread row navigates ?unread=true on and back off", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all`, { unreadStreamCount: 3 })

    expect(hrefOf(/Unread/)).toBe(`/w/${WS}/board?lens=all&unread=true`)
    await user.click(screen.getByRole("link", { name: /Unread/ }))
    expect(new URL(currentLoc(), "http://x").searchParams.get("unread")).toBe("true")

    await user.click(screen.getByRole("link", { name: /Unread/ }))
    expect(new URL(currentLoc(), "http://x").searchParams.get("unread")).toBeNull()
  })

  it("pinning a lens writes the home-lens preference and clears any view home", async () => {
    const user = userEvent.setup()
    const { updatePreferences } = stub({ boardDefaultLens: "all" })
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "Actions for Mine" }))
    await user.click(await screen.findByRole("menuitem", { name: /Set as board home/ }))
    expect(updatePreferences).toHaveBeenCalledWith({ boardDefaultLens: "mine", boardDefaultViewId: null })
  })

  it("renaming a saved view fires the update mutation with the new name", async () => {
    const user = userEvent.setup()
    const { update } = stub({ views: [view()], boardDefaultLens: "all" })
    mountAt(`/w/${WS}/board`)

    await user.click(screen.getByRole("button", { name: "Actions for Design work" }))
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }))
    const input = await screen.findByPlaceholderText("View name")
    await user.clear(input)
    await user.type(input, "Renamed")
    await user.click(screen.getByRole("button", { name: "Rename" }))

    expect(update.mutate).toHaveBeenCalledWith({ id: "boardview_1", input: { name: "Renamed" } })
  })
})
