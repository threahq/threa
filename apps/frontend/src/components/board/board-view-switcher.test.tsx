import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { render, screen, userEvent, within } from "@/test"
import type { BoardView } from "@threahq/types"
import * as Contexts from "@/contexts"
import * as BoardViewsHooks from "@/hooks/use-board-views"
import * as InputMode from "@/hooks/use-input-mode"
import { BoardViewSwitcher } from "./board-view-switcher"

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

function stub(opts: { views?: BoardView[]; homeViewId?: string | null; boardDefaultLens?: string } = {}) {
  const views = opts.views ?? []
  const updatePreferences = vi.fn()
  const save = { mutate: vi.fn() }
  const update = { mutate: vi.fn() }
  const remove = { mutate: vi.fn() }
  vi.spyOn(Contexts, "usePreferencesOptional").mockReturnValue({
    preferences: { boardDefaultLens: opts.boardDefaultLens ?? "all", boardDefaultViewId: opts.homeViewId ?? null },
    updatePreferences,
  } as unknown as ReturnType<typeof Contexts.usePreferencesOptional>)
  vi.spyOn(BoardViewsHooks, "useBoardViews").mockReturnValue({
    data: views,
  } as unknown as ReturnType<typeof BoardViewsHooks.useBoardViews>)
  vi.spyOn(BoardViewsHooks, "useBoardHome").mockReturnValue({
    view: views.find((v) => v.id === opts.homeViewId) ?? null,
  })
  vi.spyOn(BoardViewsHooks, "useSaveBoardView").mockReturnValue(
    save as unknown as ReturnType<typeof BoardViewsHooks.useSaveBoardView>
  )
  vi.spyOn(BoardViewsHooks, "useUpdateBoardView").mockReturnValue(
    update as unknown as ReturnType<typeof BoardViewsHooks.useUpdateBoardView>
  )
  vi.spyOn(BoardViewsHooks, "useDeleteBoardView").mockReturnValue(
    remove as unknown as ReturnType<typeof BoardViewsHooks.useDeleteBoardView>
  )
  vi.spyOn(InputMode, "useInputMode").mockReturnValue("mouse")
  return { updatePreferences, save, update, remove }
}

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>
}

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <BoardViewSwitcher workspaceId={WS} />
    </MemoryRouter>
  )
}

async function openSwitcher(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^Board view:/ }))
  return screen.findByRole("dialog")
}

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.restoreAllMocks())

describe("BoardViewSwitcher", () => {
  it("should name the active saved view on the trigger and mark it and Board home in the menu", async () => {
    const user = userEvent.setup()
    stub({ views: [view(), view({ id: "boardview_2", name: "Ops", sortOrder: 1 })], homeViewId: "boardview_1" })
    mountAt(`/w/${WS}/board?lens=mine&in=stream_1`)

    expect(screen.getByRole("button", { name: "Board view: Design work" })).toBeInTheDocument()
    const menu = await openSwitcher(user)

    const active = within(menu).getByRole("link", { name: /Design work/ })
    expect(active).toHaveAttribute("aria-current", "true")
    expect(active).toHaveTextContent("(Board home)")
    expect(within(menu).getByRole("link", { name: "Ops" })).not.toHaveAttribute("aria-current")
    expect(within(menu).getByRole("link", { name: "Mine" })).not.toHaveAttribute("aria-current")
  })

  it("should show the lens when nothing is filtered and Custom when filters match no saved view", () => {
    stub()
    const { unmount } = mountAt(`/w/${WS}/board?lens=mine`)
    expect(screen.getByRole("button", { name: "Board view: Mine" })).toBeInTheDocument()
    unmount()

    mountAt(`/w/${WS}/board?lens=mine&is=channel`)
    expect(screen.getByRole("button", { name: "Board view: Custom" })).toBeInTheDocument()
  })

  it("should link lenses and views to the same URLs the sidebar used", async () => {
    const user = userEvent.setup()
    stub({ views: [view()] })
    mountAt(`/w/${WS}/board?lens=mine&label=label_a&unread=true&panel=p_1`)
    const menu = await openSwitcher(user)

    expect(within(menu).getByRole("link", { name: /All/ })).toHaveAttribute("href", `/w/${WS}/board?lens=all&panel=p_1`)
    expect(within(menu).getByRole("link", { name: /Mine/ })).toHaveAttribute(
      "href",
      `/w/${WS}/board?lens=mine&label=label_a&unread=true&panel=p_1`
    )
    expect(within(menu).getByRole("link", { name: "Design work" })).toHaveAttribute(
      "href",
      `/w/${WS}/board?lens=mine&in=stream_1`
    )

    await user.click(within(menu).getByRole("link", { name: "Design work" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=mine&in=stream_1`)
    expect(screen.getByRole("button", { name: "Board view: Design work" })).toBeInTheDocument()
  })

  it("should save the current filters as a view from the page", async () => {
    const user = userEvent.setup()
    const { save } = stub()
    mountAt(`/w/${WS}/board?lens=mine&in=stream_1&not-is=system`)
    const menu = await openSwitcher(user)

    await user.click(within(menu).getByRole("button", { name: "Save current filters as a view" }))
    await user.type(await screen.findByPlaceholderText("View name"), "Focus")
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(save.mutate).toHaveBeenCalledWith({
      name: "Focus",
      baseLens: "mine",
      scopeStreamIds: ["stream_1"],
      scopeStreamTypes: [],
      scopeLabelIds: [],
      excludeStreamIds: [],
      excludeStreamTypes: ["system"],
      excludeLabelIds: [],
    })
  })

  it("should not offer saving when the selection is already a saved view or has no filters", async () => {
    const user = userEvent.setup()
    stub({ views: [view()] })
    const { unmount } = mountAt(`/w/${WS}/board?lens=mine&in=stream_1`)
    expect(
      within(await openSwitcher(user)).getByRole("button", { name: "Save current filters as a view" })
    ).toBeDisabled()
    unmount()

    mountAt(`/w/${WS}/board?lens=mine`)
    expect(
      within(await openSwitcher(user)).getByRole("button", { name: "Save current filters as a view" })
    ).toBeDisabled()
  })

  it("should pin a view or a lens as Board home", async () => {
    const user = userEvent.setup()
    const { updatePreferences } = stub({ views: [view()] })
    mountAt(`/w/${WS}/board?lens=all`)
    let menu = await openSwitcher(user)

    await user.click(within(menu).getByRole("button", { name: "Actions for Design work" }))
    await user.click(await screen.findByRole("menuitem", { name: "Set as board home" }))
    expect(updatePreferences).toHaveBeenCalledWith({ boardDefaultViewId: "boardview_1" })

    menu = screen.getByRole("dialog")
    await user.click(within(menu).getByRole("button", { name: "Actions for Mine" }))
    await user.click(await screen.findByRole("menuitem", { name: "Set as board home" }))
    expect(updatePreferences).toHaveBeenCalledWith({ boardDefaultLens: "mine", boardDefaultViewId: null })
  })

  it("should rename and delete a saved view", async () => {
    const user = userEvent.setup()
    const { update, remove } = stub({ views: [view()] })
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(within(await openSwitcher(user)).getByRole("button", { name: "Actions for Design work" }))
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }))
    const input = await screen.findByPlaceholderText("View name")
    await user.clear(input)
    await user.type(input, "Renamed")
    await user.click(screen.getByRole("button", { name: "Rename" }))
    expect(update.mutate).toHaveBeenCalledWith({ id: "boardview_1", input: { name: "Renamed" } })

    await user.click(within(await openSwitcher(user)).getByRole("button", { name: "Actions for Design work" }))
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }))
    expect(remove.mutate).toHaveBeenCalledWith("boardview_1")
  })
})
