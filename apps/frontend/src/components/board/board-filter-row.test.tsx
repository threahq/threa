import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { fireEvent, render, screen, userEvent, waitFor, within } from "@/test"
import * as ConversationsHooks from "@/hooks/use-conversations"
import * as WorkspaceStore from "@/stores/workspace-store"
import * as BoardExclusions from "@/stores/board-exclusions-store"
import * as InputMode from "@/hooks/use-input-mode"
import { BoardFilterRow } from "./board-filter-row"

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
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>
}

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <BoardFilterRow workspaceId={WS} />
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

describe("BoardFilterRow", () => {
  it("should switch between all and unread posts with the sidebar's unread-stream count", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "all posts" }))
    const unread = await screen.findByRole("menuitem", { name: /Unread/ })
    expect(unread).toHaveTextContent("Unread2")
    expect(unread).toHaveAttribute("href", `/w/${WS}/board?lens=all&unread=true`)

    await user.click(unread)
    expect(params().get("unread")).toBe("true")

    await user.click(screen.getByRole("button", { name: "unread" }))
    expect(await screen.findByRole("menuitem", { name: /Unread/ })).toHaveAttribute("aria-current", "true")
    await user.click(screen.getByRole("menuitem", { name: "All posts" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all`)
  })

  it("should switch to your conversations and back while keeping the filters", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all&in=stream_1`)

    await user.click(screen.getByRole("button", { name: "all conversations" }))
    await user.click(await screen.findByRole("menuitem", { name: "Your conversations" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=mine&in=stream_1`)

    await user.click(screen.getByRole("button", { name: "your conversations" }))
    await user.click(await screen.findByRole("menuitem", { name: "All conversations" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all&in=stream_1`)
  })

  it("should write every Filter menu choice to its board URL param", async () => {
    const user = userEvent.setup()
    const { mute, unmute } = stub()
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "Filter: all streams" }))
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

  it("should remove just one filter when its chip is removed", async () => {
    const user = userEvent.setup()
    stub()
    mountAt(`/w/${WS}/board?lens=all&in=stream_1&label=label_a`)

    await user.click(screen.getByRole("button", { name: "Remove #design from the board scope" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all&label=label_a`)
  })

  it("should clear every filter and only offer Clear when something is filtered", async () => {
    const user = userEvent.setup()
    stub()
    const { unmount } = mountAt(`/w/${WS}/board?lens=all`)
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull()
    unmount()

    mountAt(`/w/${WS}/board?lens=mine&in=stream_1&not-label=label_b&unread=true&drafts=true&archived=true`)
    await user.click(screen.getByRole("link", { name: "Clear" }))
    expect(screen.getByTestId("loc")).toHaveTextContent(`/w/${WS}/board?lens=all`)
    expect(screen.queryByRole("link", { name: "Clear" })).toBeNull()
  })

  it("should open the Filter menu as a sheet with Done on touch", async () => {
    const user = userEvent.setup()
    stub({ inputMode: "touch" })
    mountAt(`/w/${WS}/board?lens=all`)

    await user.click(screen.getByRole("button", { name: "Filter: all streams" }))
    const sheet = await screen.findByRole("dialog", { name: "Filter" })
    fireEvent.click(within(sheet).getByRole("button", { name: "#design" }))
    expect(params().get("in")).toBe("stream_1")

    fireEvent.click(within(sheet).getByRole("button", { name: "Done" }))
    await waitFor(() => expect(sheet).toHaveAttribute("data-state", "closed"))
  })
})
