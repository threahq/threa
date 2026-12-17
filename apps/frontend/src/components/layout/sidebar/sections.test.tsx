import { afterEach, describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import * as useMobileModule from "@/hooks/use-mobile"
import * as hooksModule from "@/hooks"
import { render as renderWithProviders } from "@/test"
import { createDmDraftId } from "@/hooks"
import { spyOnExport } from "@/test/spy"
import * as streamItemModule from "./stream-item"
import { SectionHeader, StreamSection, sectionVisibleItems } from "./sections"
import type { SectionViewOptions } from "./section-view-options"
import type { StreamItemData } from "./types"

function makeItem(id: string): StreamItemData {
  return { id } as unknown as StreamItemData
}

function renderHeader(props: Partial<Parameters<typeof SectionHeader>[0]> = {}) {
  const onToggle = vi.fn()
  render(
    <MemoryRouter>
      <SectionHeader label="Reading list" state="open" onToggle={onToggle} {...props} />
    </MemoryRouter>
  )
  return { onToggle }
}

describe("sectionVisibleItems", () => {
  const items = ["a", "b", "c"].map(makeItem)

  it("caps a tiered section at the tier limit, keeping active rows past the cap", () => {
    const many = Array.from({ length: 12 }, (_, i) => makeItem(`s${i}`))
    const { visible, hiddenCount } = sectionVisibleItems(many, {
      tiered: true,
      filter: "all",
      moreOpen: false,
      isActive: (stream) => stream.id === "s11",
    })
    expect(visible.map((i) => i.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s11"])
    expect(hiddenCount).toBe(1)
  })

  it("hides quiet rows behind the more count when filtered to unread, preserving order", () => {
    const { visible, hiddenCount } = sectionVisibleItems(items, {
      tiered: false,
      filter: "unread",
      moreOpen: false,
      isActive: (stream) => stream.id === "b",
    })
    expect(visible.map((i) => i.id)).toEqual(["b"])
    expect(hiddenCount).toBe(2)
  })

  it("never reorders — an active row mid-list stays in place", () => {
    const { visible } = sectionVisibleItems(items, {
      tiered: false,
      filter: "all",
      moreOpen: false,
      isActive: (stream) => stream.id === "a",
    })
    expect(visible.map((i) => i.id)).toEqual(["a", "b", "c"])
  })

  describe("thread tree groups", () => {
    const kid = (id: string, parent: string) => ({ id, treeParentId: parent }) as unknown as StreamItemData
    const tree = [makeItem("root"), kid("t_quiet", "root"), kid("t_live", "root"), makeItem("solo")]

    it("should show only active threads and bring their quiet root along as context when filtered to unread", () => {
      const result = sectionVisibleItems(tree, {
        tiered: false,
        filter: "unread",
        moreOpen: false,
        isActive: (stream) => stream.id === "t_live",
      })
      expect({
        ids: result.visible.map((i) => i.id),
        hiddenCount: result.hiddenCount,
        context: [...result.contextIds],
      }).toEqual({ ids: ["root", "t_live"], hiddenCount: 2, context: ["root"] })
    })

    it("should surface an active thread past the tier limit with its root as context", () => {
      const filler = Array.from({ length: 10 }, (_, i) => makeItem(`f${i}`))
      const result = sectionVisibleItems([...filler, ...tree], {
        tiered: true,
        filter: "all",
        moreOpen: false,
        isActive: (stream) => stream.id === "t_live",
      })
      expect({ ids: result.visible.slice(10).map((i) => i.id), context: [...result.contextIds] }).toEqual({
        ids: ["root", "t_live"],
        context: ["root"],
      })
    })
  })
})

describe("SectionHeader open link", () => {
  it("still toggles the section when the header itself is clicked", async () => {
    const { onToggle } = renderHeader({ titleHref: "/w/ws_1/labels/label_1" })

    await userEvent.click(screen.getByRole("button", { name: /collapse reading list/i }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe("SectionHeader board-mode Scope all", () => {
  it("does not toggle the section and collapses on mobile when scoping", async () => {
    const onTitleNavigate = vi.fn()
    const { onToggle } = renderHeader({
      label: "Reading list",
      scopeAllHref: "/w/ws_1/board?in=a",
      onTitleNavigate,
    })

    await userEvent.click(screen.getByRole("link", { name: "Scope board to Reading list streams" }))

    expect(onTitleNavigate).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
  })
})

describe("SectionHeader board-mode filter affordance", () => {
  it("tints the active filter and points it at the clearing URL", () => {
    renderHeader({
      label: "Design",
      titleHref: "/w/ws_1/board?lens=all",
      titleActionLabel: "Clear board filter Design",
      filterAffordance: true,
      filterActive: true,
    })

    const link = screen.getByRole("link", { name: "Clear board filter Design" })
    expect(link).toHaveAttribute("href", "/w/ws_1/board?lens=all")
    expect(link).toHaveAttribute("aria-current", "true")
    expect(link.className).toContain("bg-primary/10")
  })
})

function makeViewOptions(over: Partial<SectionViewOptions> = {}): SectionViewOptions {
  return {
    filter: "all",
    order: "name",
    orderOptions: ["name", "activity", "joined"],
    reverse: false,
    onChange: vi.fn(),
    ...over,
  }
}

describe("SectionHeader view options", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should report a filter or a new order starting in its natural direction", async () => {
    vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
    const viewOptions = makeViewOptions({ reverse: true })
    renderHeader({ label: "Channels", viewOptions })
    await userEvent.click(screen.getByRole("button", { name: "Channels view options" }))

    await userEvent.click(screen.getByRole("menuitemradio", { name: "Unread" }))
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Latest activity" }))

    expect(viewOptions.onChange).toHaveBeenCalledWith({ filter: "unread" })
    expect(viewOptions.onChange).toHaveBeenCalledWith({ order: "activity", reverse: false })
    expect(screen.getByRole("menu", { name: "Channels view options" })).toBeInTheDocument()
  })

  it("should flip the direction when the current order is picked again", async () => {
    vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
    const viewOptions = makeViewOptions({ order: "name", reverse: true })
    renderHeader({ label: "Channels", viewOptions })
    await userEvent.click(screen.getByRole("button", { name: "Channels view options" }))

    await userEvent.click(screen.getByRole("menuitemradio", { name: "A–Z, reversed" }))

    expect(viewOptions.onChange).toHaveBeenCalledWith({ order: "name", reverse: false })
  })

  it("should close the menu on Escape and return focus to the opener", async () => {
    vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
    renderHeader({ label: "Channels", viewOptions: makeViewOptions() })
    await userEvent.click(screen.getByRole("button", { name: "Channels view options" }))

    await userEvent.keyboard("{Escape}")

    expect(screen.queryByRole("menu", { name: "Channels view options" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Channels view options" })).toHaveFocus()
  })
})

describe("StreamSection drag sources", () => {
  it("should not make a draft row a drag source when stream dragging is on", () => {
    spyOnExport(streamItemModule, "StreamItem").mockReturnValue((({ stream }: { stream: StreamItemData }) => (
      <a href={`/w/ws_1/s/${stream.id}`}>{stream.id}</a>
    )) as typeof streamItemModule.StreamItem)
    const items = ["stream_1", "draft_abc", createDmDraftId("user_2")].map(
      (id) => ({ id, type: "scratchpad" }) as unknown as StreamItemData
    )
    render(
      <MemoryRouter>
        <StreamSection
          label="Recent"
          items={items}
          streamsById={new Map(items.map((item) => [item.id, item]))}
          workspaceId="ws_1"
          getUnreadCount={() => 0}
          getMentionCount={() => 0}
          streamDragEnabled
        />
      </MemoryRouter>
    )

    expect(
      Object.fromEntries(
        items.map(({ id }) => [id, screen.getByText(id).closest("[draggable]")?.getAttribute("draggable") ?? null])
      )
    ).toEqual({ stream_1: "true", draft_abc: null, draft_dm_user_2: null })
  })
})

describe("StreamSection collapsed reaction", () => {
  it("should carry an unseen reaction up to the collapsed header", () => {
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: () => "Ana",
    } as unknown as ReturnType<typeof hooksModule.useActors>)
    const items = [
      { id: "stream_1", type: "channel" },
      {
        id: "stream_2",
        type: "channel",
        unreadReaction: { emojis: ["👍"], actorId: "usr_ana", actorType: "user", count: 1 },
      },
    ] as unknown as StreamItemData[]
    renderWithProviders(
      <MemoryRouter>
        <StreamSection
          label="Everything else"
          items={items}
          streamsById={new Map(items.map((item) => [item.id, item]))}
          workspaceId="ws_1"
          getUnreadCount={() => 0}
          getMentionCount={() => 0}
          state="collapsed"
        />
      </MemoryRouter>
    )

    expect(screen.getByRole("img", { name: "Ana reacted" })).toBeInTheDocument()
  })
})
