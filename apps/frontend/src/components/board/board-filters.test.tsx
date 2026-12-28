import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation, useNavigationType } from "react-router-dom"
import { fireEvent, render, screen, userEvent, waitFor, within } from "@/test"
import * as ConversationsHooks from "@/hooks/use-conversations"
import * as WorkspaceStore from "@/stores/workspace-store"
import * as BoardExclusions from "@/stores/board-exclusions-store"
import * as InputMode from "@/hooks/use-input-mode"
import { BoardFilterControls, BoardFilterLine } from "./board-filters"

const WS = "workspace_1"

function stream(id: string, slug: string) {
  return {
    id,
    type: "channel",
    slug,
    displayName: slug,
    visibility: "public",
    archivedAt: null,
    parentStreamId: null,
    rootStreamId: null,
    purpose: null,
    lastMessagePreview: null,
  }
}

function stub(opts: { inputMode?: "mouse" | "touch" } = {}) {
  const mute = { mutate: vi.fn() }
  const unmute = { mutate: vi.fn() }
  vi.spyOn(InputMode, "useInputMode").mockReturnValue(opts.inputMode ?? "mouse")
  vi.spyOn(ConversationsHooks, "useMuteStream").mockReturnValue(mute as never)
  vi.spyOn(ConversationsHooks, "useUnmuteStream").mockReturnValue(unmute as never)
  vi.spyOn(WorkspaceStore, "useWorkspaceStreams").mockReturnValue([
    stream("stream_1", "design"),
    stream("stream_2", "ops"),
    stream("stream_3", "quiet"),
  ] as unknown as ReturnType<typeof WorkspaceStore.useWorkspaceStreams>)
  vi.spyOn(WorkspaceStore, "useWorkspaceStreamMemberships").mockReturnValue(
    ["stream_1", "stream_2", "stream_3"].map((streamId) => ({ streamId })) as unknown as ReturnType<
      typeof WorkspaceStore.useWorkspaceStreamMemberships
    >
  )
  vi.spyOn(WorkspaceStore, "useWorkspaceUnreadState").mockReturnValue({
    unreadCounts: { stream_1: 2, stream_2: 1, stream_3: 4 },
    mentionCounts: {},
    activityCounts: {},
    mutedStreamIds: ["stream_3"],
  } as unknown as ReturnType<typeof WorkspaceStore.useWorkspaceUnreadState>)
  vi.spyOn(WorkspaceStore, "useWorkspaceUsers").mockReturnValue([])
  vi.spyOn(WorkspaceStore, "useWorkspaceDmPeers").mockReturnValue([])
  vi.spyOn(WorkspaceStore, "useWorkspaceLabels").mockReturnValue([
    { id: "label_a", name: "Urgent", color: "#ff0000", emoji: null, archivedAt: null },
    { id: "label_b", name: "Later", color: "#00ff00", emoji: null, archivedAt: null },
  ] as unknown as ReturnType<typeof WorkspaceStore.useWorkspaceLabels>)
  vi.spyOn(BoardExclusions, "useBoardMutedStreamIds").mockReturnValue(new Set(["stream_2"]))
  return { mute, unmute }
}

function LocationProbe() {
  const loc = useLocation()
  const navigationType = useNavigationType()
  return (
    <>
      <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>
      <div data-testid="navigation">{navigationType}</div>
    </>
  )
}

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <BoardFilterControls workspaceId={WS} unread={{ total: 2, shown: 1, hiddenByFilters: 1 }} />
      <BoardFilterLine workspaceId={WS} />
    </MemoryRouter>
  )
}

function params(): URLSearchParams {
  return new URL(screen.getByTestId("loc").textContent ?? "", "http://x").searchParams
}

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => vi.restoreAllMocks())

describe("Board filters", () => {
  it("should toggle unread in the URL, and say how many unread streams the filters leave while it is on", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all&in=stream_1`)

    const unread = screen.getByRole("button", { name: "Unread 2" })
    expect(unread).toHaveAttribute("aria-pressed", "false")

    await user.click(unread)
    expect(Object.fromEntries(params())).toEqual({ lens: "all", in: "stream_1", unread: "true" })
    expect(screen.getByTestId("navigation")).toHaveTextContent("REPLACE")
    expect(unread).toHaveAttribute("aria-pressed", "true")
    expect(unread).toHaveAccessibleName("Unread 1/2")

    await user.click(unread)
    expect(Object.fromEntries(params())).toEqual({ lens: "all", in: "stream_1" })
    expect(unread).toHaveAttribute("aria-pressed", "false")
    expect(unread).toHaveAccessibleName("Unread 2")
  })

  it("should write every Filter menu choice to its board URL param", async () => {
    const user = userEvent.setup()
    const { mute, unmute } = stub()
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "Filter" }))
    const menu = await screen.findByRole("dialog")
    expect(within(menu).getByRole("textbox", { name: "Find a stream to filter the board by" })).toHaveFocus()
    const streams = within(menu).getByRole("region", { name: "Streams" })
    const types = within(menu).getByRole("region", { name: "Type" })
    const labels = within(menu).getByRole("region", { name: "Labels" })

    await user.click(within(streams).getByRole("button", { name: "#design" }))
    await user.click(within(streams).getByRole("button", { name: "Exclude #ops from the board" }))
    await user.click(within(types).getByRole("button", { name: "Channels" }))
    await user.click(within(types).getByRole("button", { name: "Exclude System from the board" }))
    await user.click(within(labels).getByRole("button", { name: "Urgent" }))
    await user.click(within(labels).getByRole("button", { name: "Exclude Later from the board" }))
    await user.click(within(menu).getByRole("button", { name: "With drafts" }))
    await user.click(within(menu).getByRole("button", { name: "Archived" }))

    expect(Object.fromEntries(params())).toEqual({
      lens: "all",
      in: "stream_1",
      "not-in": "stream_2",
      is: "channel",
      "not-is": "system",
      label: "label_a",
      "not-label": "label_b",
      drafts: "true",
      archived: "true",
    })

    await user.click(within(streams).getByRole("button", { name: "Mute #design from the board" }))
    expect(mute.mutate).toHaveBeenCalledWith("stream_1")
    await user.click(within(streams).getByRole("button", { name: "Unmute #ops on the board" }))
    expect(unmute.mutate).toHaveBeenCalledWith("stream_2")

    await user.click(within(menu).getByRole("button", { name: "Archived" }))
    expect(params().get("archived")).toBeNull()
  })

  it("should keep keyboard focus in the open menu after Clear", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all&in=stream_1`)

    await user.click(screen.getByRole("button", { name: "Filter, 1 on" }))
    const menu = await screen.findByRole("dialog")
    within(menu).getByRole("link", { name: "Clear" }).focus()
    await user.keyboard("{Enter}")

    expect(Object.fromEntries(params())).toEqual({ lens: "all" })
    expect(menu).toHaveFocus()
  })

  it("should remove just one filter when its chip is removed", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all&in=stream_1&label=label_a`)

    await user.click(screen.getByRole("button", { name: "Remove #design from the board scope" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all&label=label_a`)
  })

  it("should clear every filter from the line, back to everything", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=mine&in=stream_1&not-label=label_b&unread=true&drafts=true&archived=true`)

    const line = screen.getByRole("group", { name: "Board filters" })
    await user.click(within(line).getByRole("link", { name: "Clear" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all`)
  })

  it("should keep the touch sheet open through choices and Clear until Done", async () => {
    const user = userEvent.setup()
    stub({ inputMode: "touch" })
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "Filter" }))
    const sheet = await screen.findByRole("dialog", { name: "Filter" })
    expect(within(sheet).queryByRole("link", { name: "Clear" })).toBeNull()
    fireEvent.click(within(sheet).getByRole("button", { name: "#design" }))
    fireEvent.click(within(sheet).getByRole("button", { name: "Archived" }))
    expect(Object.fromEntries(params())).toEqual({ lens: "all", in: "stream_1", archived: "true" })
    expect(screen.getByRole("button", { name: "Filter, 2 on", hidden: true })).toBeInTheDocument()

    fireEvent.click(within(sheet).getByRole("link", { name: "Clear" }))
    expect(Object.fromEntries(params())).toEqual({ lens: "all" })
    expect(screen.getByTestId("navigation")).toHaveTextContent("REPLACE")
    expect(within(sheet).queryByRole("link", { name: "Clear" })).toBeNull()
    expect(sheet).toHaveAttribute("data-state", "open")

    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }))
    await waitFor(() => expect(sheet).toHaveAttribute("data-state", "closed"))
  })
})
