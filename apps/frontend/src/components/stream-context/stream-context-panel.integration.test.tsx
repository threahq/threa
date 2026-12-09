import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createElement, Fragment, useState } from "react"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { AuthContext } from "@/auth"
import { TooltipProvider } from "@/components/ui/tooltip"
import { streamContextApi } from "@/api"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the real panel read path
import { db, type CachedStreamContextItem } from "@/db"
import * as hooks from "@/hooks"
import * as connectionStatus from "@/components/layout/connection-status"
import { streamKeys } from "@/hooks/use-streams"
import { delegationKeys } from "@/hooks/use-stream-delegations"
import { agentOutcomeKeys } from "@/hooks/use-agent-outcomes"
import * as streamContextListModule from "@/components/stream-context/stream-context-list"
import {
  streamContextItemKey,
  type AgentOutcomeSummary,
  type DelegationSummary,
  type ListStreamContextResponse,
  type StreamContextItem,
} from "@threahq/types"
import type { Filter } from "./stream-context-chrome"
import { StreamContextIndexPanel } from "./stream-context-index-panel"

const WS = "ws_1"
const STREAM = "stream_root"
const THREAD = "stream_thread"
const WORKOS_ME = "workos_me"

const EMPTY_COUNTS = {
  pull_request: 0,
  link: 0,
  media: 0,
  file: 0,
  memo: 0,
  delegation: 0,
  follow_up: 0,
  thread: 0,
  doc: 0,
}

/**
 * jsdom has no IntersectionObserver; capture the callbacks so a test can fire them.
 * The panel observes only once a first page with a cursor has landed, which is
 * later than the list call itself, so wait for the observer before firing.
 */
let observerCallbacks: IntersectionObserverCallback[] = []
async function triggerSentinel() {
  await waitFor(() => expect(observerCallbacks).not.toHaveLength(0))
  for (const cb of observerCallbacks) {
    cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
  }
}

function serverItem(
  overrides: Partial<Omit<StreamContextItem, "detail">> &
    Pick<StreamContextItem, "category" | "refId"> & { detail?: Record<string, unknown> }
) {
  const sourceMessageId = overrides.sourceMessageId ?? `msg_${overrides.refId}`
  return {
    key: streamContextItemKey({ category: overrides.category, refId: overrides.refId, sourceMessageId }),
    refKind: "url",
    groupKey: overrides.refId,
    streamId: STREAM,
    sourceMessageId,
    authorId: "usr_1",
    occurredAt: "2026-06-24T10:00:00.000Z",
    sequence: "1",
    snippet: "",
    occurrenceCount: 1,
    detail: {},
    ...overrides,
  } as unknown as StreamContextItem
}

function cachedRow(item: StreamContextItem, extra: Partial<CachedStreamContextItem> = {}): CachedStreamContextItem {
  return {
    ...item,
    workspaceId: WS,
    rootStreamId: STREAM,
    groupRef: `${item.category}:${item.groupKey}`,
    _cachedAt: Date.now(),
    ...extra,
  }
}

function listResponse(overrides: Partial<ListStreamContextResponse> = {}): ListStreamContextResponse {
  return { items: [], counts: { ...EMPTY_COUNTS }, nextCursor: null, mode: "index", ...overrides }
}

function renderPanel(
  options: {
    filter?: Filter
    streamId?: string
    memberIds?: string[]
    outcomes?: AgentOutcomeSummary[]
    delegations?: DelegationSummary[]
  } = {}
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (options.memberIds) {
    queryClient.setQueryData(streamKeys.bootstrap(WS, STREAM), {
      members: options.memberIds.map((memberId) => ({ streamId: STREAM, memberId })),
    })
  }
  queryClient.setQueryData(delegationKeys.stream(WS, STREAM), { delegations: options.delegations ?? [] })
  queryClient.setQueryData(agentOutcomeKeys.stream(WS, STREAM), {
    items: options.outcomes ?? [],
    nextCursor: null,
    outstandingCount: options.outcomes?.length ?? 0,
  })
  const onJumpToMessage = vi.fn()
  const onFilterChange = vi.fn()
  // The pane keeps the filter in its id; here it is plain state.
  function Panel() {
    const [filter, setFilter] = useState<Filter>(options.filter ?? "all")
    return (
      <StreamContextIndexPanel
        workspaceId={WS}
        streamId={options.streamId ?? STREAM}
        filter={filter}
        onFilterChange={(next) => {
          onFilterChange(next)
          setFilter(next)
        }}
        header={() => null}
        onJumpToMessage={onJumpToMessage}
        onOpenThread={vi.fn()}
        onOpenMemo={vi.fn()}
        onOpenGallery={vi.fn()}
      />
    )
  }
  render(
    // A `:workspaceId` route segment, not a bare path: the filter menu's user
    // picker reads the workspace off the route (`useMentionables`), so a
    // param-less router silently offers nobody and makes a scoping test vacuous.
    <MemoryRouter initialEntries={[`/w/${WS}/s`]}>
      <AuthContext.Provider value={{ user: { id: WORKOS_ME }, loading: false } as never}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Routes>
              <Route path="/w/:workspaceId/*" element={<Panel />} />
            </Routes>
          </TooltipProvider>
        </QueryClientProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  )
  return { onJumpToMessage, onFilterChange }
}

beforeEach(async () => {
  vi.restoreAllMocks()
  // `virtua` renders zero rows under jsdom's zero-height, no-op-ResizeObserver
  // layout, so swap the panel's virtualization seam for a passthrough that
  // renders every child — these tests exercise the real rows; the windowing
  // itself is verified in a browser. Same swap board.test.tsx makes (INV-48).
  vi.spyOn(streamContextListModule, "StreamContextList").mockImplementation(({ children }) =>
    createElement(Fragment, null, children)
  )
  observerCallbacks = []
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
        observerCallbacks.push(cb)
      }
      observe() {}
      // A disconnected observer must stop firing, or a re-render's stale
      // callback pages a second time and clobbers the real page.
      disconnect() {
        observerCallbacks = observerCallbacks.filter((cb) => cb !== this.cb)
      }
      unobserve() {}
      takeRecords() {
        return []
      }
    }
  )
  vi.spyOn(hooks, "useFormattedDate").mockReturnValue({
    formatRelative: () => "now",
  } as unknown as ReturnType<typeof hooks.useFormattedDate>)
  vi.spyOn(connectionStatus, "useIsOnline").mockReturnValue(true)
  await db.streamContextItems.clear()
  await db.events.clear()
  await db.streams.clear()
  await db.workspaceUsers.clear()
  await db.streams.put({ id: STREAM, workspaceId: WS, rootStreamId: null } as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("StreamContextPanel", () => {
  it("renders a follow-up row with its status and jumps to the scheduled event, on the local path", async () => {
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: null, mode: "client" }))
    const followUp: AgentOutcomeSummary = {
      id: "afu_1",
      kind: "follow_up",
      streamId: STREAM,
      title: "Check the staging deploy",
      status: "pending",
      scheduledFor: "2026-06-25T09:00:00.000Z",
      claimedByLabel: null,
      statusNote: null,
      resultMessageId: null,
      actorType: "persona",
      actorId: "persona_1",
      createdAt: "2026-06-24T10:00:00.000Z",
      statusChangedAt: "2026-06-24T10:00:00.000Z",
      occursAt: "2026-06-25T09:00:00.000Z",
      anchorEventId: "event_followup",
    }

    const { onJumpToMessage } = renderPanel({ outcomes: [followUp] })

    expect(await screen.findByText("Check the staging deploy")).toBeInTheDocument()
    expect(screen.getByText("Scheduled")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Go to follow-up Check the staging deploy" }))
    expect(onJumpToMessage).toHaveBeenCalledWith("event_followup")
  })

  it("renders rows from IDB and appends the next page when the sentinel intersects", async () => {
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://a.example",
          detail: { url: "https://a.example", title: "Alpha" },
        })
      ),
    ])
    const page2 = serverItem({
      category: "link",
      refId: "https://b.example",
      occurredAt: "2026-06-23T10:00:00.000Z",
      detail: { url: "https://b.example", title: "Bravo" },
    })
    const list = vi
      .spyOn(streamContextApi, "list")
      .mockResolvedValueOnce(listResponse({ counts: { ...EMPTY_COUNTS, link: 2 }, nextCursor: "c1" }))
      .mockResolvedValueOnce(listResponse({ items: [page2], counts: null }))

    renderPanel()

    expect(await screen.findByText("Alpha")).toBeInTheDocument()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))

    await triggerSentinel()
    expect(await screen.findByText("Bravo")).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)
    expect(list.mock.calls[1]?.[2]).toMatchObject({ cursor: "c1" })
  })

  it("takes chip counts from the server payload and filters by category", async () => {
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://a.example",
          detail: { url: "https://a.example", title: "Alpha" },
        })
      ),
      cachedRow(
        serverItem({
          category: "memo",
          refId: "memo_1",
          refKind: "memo",
          detail: { title: "Retention decision", knowledgeType: "decision" },
        })
      ),
    ])
    vi.spyOn(streamContextApi, "list").mockResolvedValue(
      listResponse({ counts: { ...EMPTY_COUNTS, link: 9, memo: 4 } })
    )

    renderPanel()

    const links = await screen.findByRole("button", { name: /^Links/ })
    await waitFor(() => expect(links).toHaveTextContent("9"))
    expect(screen.getByRole("button", { name: /^Memories/ })).toHaveTextContent("4")

    await userEvent.click(screen.getByRole("button", { name: /^Memories/ }))
    expect(await screen.findByText("Retention decision")).toBeInTheDocument()
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument()

    // Counts are category-independent server-side, but they ride the feed's
    // first page and that query is keyed on the category — so selecting a chip
    // must not drop the chips back to the local IDB tally while the new page
    // loads. Without the held counts this reads "1" (the cached row) mid-flight.
    expect(screen.getByRole("button", { name: /^Links/ })).toHaveTextContent("9")
    expect(screen.getByRole("button", { name: /^Memories/ })).toHaveTextContent("4")
  })

  it("lists referenced PRs under their own chip, each showing its live state", async () => {
    const PR = "https://github.com/threahq/threa/pull/1826"
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "pull_request",
          refId: PR,
          occurrenceCount: 2,
          detail: {
            url: PR,
            owner: "threahq",
            repo: "threa",
            number: 1826,
            title: "Stream PR section",
            state: "open",
            previewStatus: "completed",
          },
        })
      ),
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://a.example",
          detail: { url: "https://a.example", title: "Alpha" },
        })
      ),
    ])
    vi.spyOn(streamContextApi, "list").mockResolvedValue(
      listResponse({ counts: { ...EMPTY_COUNTS, pull_request: 1, link: 1 } })
    )

    renderPanel()

    const chip = await screen.findByRole("button", { name: /^Pull requests/ })
    expect(chip).toHaveTextContent("1")

    await userEvent.click(chip)
    expect(await screen.findByRole("link", { name: "Open Stream PR section" })).toHaveAttribute("href", PR)
    expect(screen.getByText("Open")).toBeInTheDocument()
    expect(screen.getByText("threahq/threa#1826 · 2×")).toBeInTheDocument()
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: /^Links/ }))
    expect(await screen.findByText("Alpha")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Open Stream PR section" })).toHaveAttribute("href", PR)
  })

  it("drops a cached doc row once the server stops listing it, and shows it again when it returns", async () => {
    const docItem = serverItem({
      category: "doc",
      refId: "stream_doc1",
      refKind: "doc",
      sourceMessageId: null,
      anchorEventId: "event_doc1",
      detail: { title: "Roadmap" },
    })
    const link = serverItem({
      category: "link",
      refId: "https://a.example",
      detail: { url: "https://a.example", title: "Alpha" },
    })
    await db.streamContextItems.bulkPut([cachedRow(docItem, { _cachedAt: 0 }), cachedRow(link)])
    const list = vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ items: [link] }))

    renderPanel()

    expect(await screen.findByText("Alpha")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText("Roadmap")).not.toBeInTheDocument())
    expect(list).toHaveBeenCalledTimes(1)

    cleanup()
    list.mockResolvedValue(listResponse({ items: [docItem, link] }))
    renderPanel()

    expect(await screen.findByText("Roadmap")).toBeInTheDocument()
  })

  it("drops a pending doc chip the server never confirms, and keeps other pending rows", async () => {
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "doc",
          refId: "stream_unreadable",
          refKind: "doc",
          detail: { title: "Hidden plan" },
        }),
        { _status: "pending", _cachedAt: 0 }
      ),
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://local.example",
          detail: { url: "https://local.example", title: "Local" },
        }),
        { _status: "pending" }
      ),
    ])
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse())

    renderPanel()

    expect(await screen.findByText("Local")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText("Hidden plan")).not.toBeInTheDocument())
  })

  it("keeps a doc chip that lands while the first page is in flight", async () => {
    const link = serverItem({
      category: "link",
      refId: "https://a.example",
      detail: { url: "https://a.example", title: "Alpha" },
    })
    let resolvePage: (value: ListStreamContextResponse) => void = () => {}
    const list = vi.spyOn(streamContextApi, "list").mockImplementation(
      () =>
        new Promise<ListStreamContextResponse>((resolve) => {
          resolvePage = resolve
        })
    )

    renderPanel()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    const chip = cachedRow(
      serverItem({ category: "doc", refId: "stream_new", refKind: "doc", detail: { title: "Fresh plan" } }),
      { _status: "pending" }
    )
    await db.streamContextItems.put(chip)
    resolvePage(listResponse({ items: [link] }))

    expect(await screen.findByText("Alpha")).toBeInTheDocument()
    expect(screen.getByText("Fresh plan")).toBeInTheDocument()
    expect(await db.streamContextItems.get([WS, chip.key])).toEqual(chip)
  })

  it("keeps server counts across a chip change while the new page is in flight", async () => {
    await db.streamContextItems.bulkPut([
      cachedRow(serverItem({ category: "link", refId: "https://a.example", detail: { url: "https://a.example" } })),
    ])
    let resolveSecond: (value: ListStreamContextResponse) => void = () => {}
    vi.spyOn(streamContextApi, "list")
      .mockResolvedValueOnce(listResponse({ counts: { ...EMPTY_COUNTS, link: 240, memo: 37 } }))
      .mockImplementationOnce(
        () =>
          new Promise<ListStreamContextResponse>((resolve) => {
            resolveSecond = resolve
          })
      )

    renderPanel()
    const links = await screen.findByRole("button", { name: /^Links/ })
    await waitFor(() => expect(links).toHaveTextContent("240"))

    // The second page never resolves, so this pins what the chips read while a
    // category query is still in flight — the moment the flip-flop happened.
    await userEvent.click(screen.getByRole("button", { name: /^Memories/ }))
    await waitFor(() => expect(streamContextApi.list).toHaveBeenCalledTimes(2))
    expect(screen.getByRole("button", { name: /^Links/ })).toHaveTextContent("240")
    expect(screen.getByRole("button", { name: /^Memories/ })).toHaveTextContent("37")

    resolveSecond(listResponse({ counts: { ...EMPTY_COUNTS, link: 240, memo: 37 } }))
  })

  it("turns from:@user into a chip and narrows the list", async () => {
    await db.workspaceUsers.put({ id: "usr_2", workspaceId: WS, slug: "mara", name: "Mara" } as never)
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://mine.example",
          detail: { url: "https://mine.example", title: "Mine" },
        })
      ),
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://hers.example",
          authorId: "usr_2",
          detail: { url: "https://hers.example", title: "Hers" },
        })
      ),
    ])
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse())

    renderPanel()
    expect(await screen.findByText("Mine")).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText("Search in this stream"), "from:@mara ")

    expect(await screen.findByLabelText("Remove filter @mara")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText("Mine")).not.toBeInTheDocument())
    expect(screen.getByText("Hers")).toBeInTheDocument()
  })

  it("offers from: only this stream's members, plus the viewer", async () => {
    await db.workspaceUsers.bulkPut([
      { id: "usr_me", workspaceId: WS, workosUserId: WORKOS_ME, slug: "me", name: "Me" },
      { id: "usr_2", workspaceId: WS, slug: "mara", name: "Mara" },
      { id: "usr_3", workspaceId: WS, slug: "simon", name: "Simon" },
    ] as never[])
    await db.streamContextItems.put(
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://hers.example",
          authorId: "usr_2",
          detail: { url: "https://hers.example", title: "Hers" },
        })
      )
    )
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse())

    renderPanel({ memberIds: ["usr_2"] })
    expect(await screen.findByText("Hers")).toBeInTheDocument()

    await userEvent.click(screen.getByLabelText("Add search filter"))
    await userEvent.click(await screen.findByText("From user"))

    expect(await screen.findByText("Mara")).toBeInTheDocument()
    // The viewer reads this stream without a membership row (INV-62 grants read
    // through a public root), and must still be able to find their own things.
    expect(screen.getByText("Me")).toBeInTheDocument()
    // Simon is in the workspace but not in this stream — nothing of his can ever
    // be in this feed, so filtering by him could only ever return nothing.
    expect(screen.queryByText("Simon")).not.toBeInTheDocument()
  })

  it("expands a multi-occurrence row into its occurrences, each with its own jump", async () => {
    const collapsed = serverItem({
      category: "link",
      refId: "https://shared.example",
      sourceMessageId: "msg_b",
      occurrenceCount: 2,
      detail: { url: "https://shared.example", title: "Shared" },
    })
    await db.streamContextItems.put(cachedRow(collapsed))
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: { ...EMPTY_COUNTS, link: 1 } }))
    const older = serverItem({
      category: "link",
      refId: "https://shared.example",
      sourceMessageId: "msg_a",
      occurredAt: "2026-06-20T10:00:00.000Z",
      snippet: "first share",
      detail: { url: "https://shared.example", title: "Shared" },
    })
    const occurrences = vi
      .spyOn(streamContextApi, "occurrences")
      .mockResolvedValue({ items: [collapsed, older], nextCursor: null })

    const { onJumpToMessage } = renderPanel()

    const expander = await screen.findByRole("button", { name: /Shared 2 times/ })
    await userEvent.click(expander)

    expect(await screen.findByText("first share")).toBeInTheDocument()
    expect(occurrences).toHaveBeenCalledWith(
      WS,
      STREAM,
      expect.objectContaining({ groupKey: "https://shared.example" })
    )

    await userEvent.click(screen.getByText("first share"))
    expect(onJumpToMessage).toHaveBeenCalledWith("msg_a", STREAM)
  })

  it("collapses a group into one feed row, and expanding it does not duplicate the row", async () => {
    const collapsed = serverItem({
      category: "link",
      refId: "https://shared.example",
      sourceMessageId: "msg_b",
      occurrenceCount: 2,
      detail: { url: "https://shared.example", title: "Shared" },
    })
    const older = serverItem({
      category: "link",
      refId: "https://shared.example",
      sourceMessageId: "msg_a",
      occurredAt: "2026-06-20T10:00:00.000Z",
      snippet: "first share",
      detail: { url: "https://shared.example", title: "Shared" },
    })
    await db.streamContextItems.put(cachedRow(collapsed))
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: null }))
    vi.spyOn(streamContextApi, "occurrences").mockResolvedValue({ items: [collapsed, older], nextCursor: null })

    renderPanel()

    await userEvent.click(await screen.findByRole("button", { name: /Shared 2 times/ }))
    expect(await screen.findByText("first share")).toBeInTheDocument()
    // The occurrence seed wrote both members into IDB; they must not re-enter the
    // feed as top-level rows.
    expect(screen.getAllByText("Shared")).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: /Shared 2 times/ })).toHaveLength(1)
  })

  it("jumps a delegation row to its card, which lives in an event and not a message", async () => {
    // Delegations are created by a tool call, not by posting a message, so the
    // row's only deep-link target is the `delegation:created` event. `?m=`
    // resolves an event id as readily as a message id.
    await db.streamContextItems.put(
      cachedRow(
        serverItem({
          category: "delegation",
          refKind: "delegation",
          refId: "task_1",
          sourceMessageId: null,
          anchorEventId: "event_delegation_1",
          detail: { title: "Ship the thing", status: "open" },
        })
      )
    )
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: null }))

    const { onJumpToMessage } = renderPanel()

    await userEvent.click(await screen.findByRole("button", { name: /Go to delegation/ }))
    expect(onJumpToMessage).toHaveBeenCalledWith("event_delegation_1", STREAM)
  })

  it("should jump to the thread's timeline when the occurrence lives in a thread", async () => {
    await db.streams.put({ id: THREAD, workspaceId: WS, type: "thread", rootStreamId: STREAM } as never)
    await db.streamContextItems.put(
      cachedRow(
        serverItem({
          category: "delegation",
          refKind: "delegation",
          refId: "task_1",
          streamId: THREAD,
          sourceMessageId: null,
          anchorEventId: "event_delegation_1",
          detail: { title: "Ship the thing", status: "open" },
        })
      )
    )
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: null }))

    const { onJumpToMessage } = renderPanel()

    await userEvent.click(await screen.findByRole("button", { name: /Go to delegation/ }))
    expect(onJumpToMessage.mock.calls).toEqual([["event_delegation_1", THREAD]])
  })

  it("pages into unloaded history to reach a jump target, then lands on it", async () => {
    const scrollToIndex = vi.fn()
    vi.spyOn(streamContextListModule, "StreamContextList").mockImplementation(({ children, listRef }) => {
      if (listRef) (listRef as { current: unknown }).current = { scrollToIndex }
      return createElement(Fragment, null, children)
    })
    // Only the newest day is cached; the 12th arrives with the jump's page.
    const older = serverItem({
      category: "link",
      refId: "https://older.example",
      occurredAt: "2026-07-12T10:00:00.000Z",
    })
    await db.streamContextItems.put(
      cachedRow(
        serverItem({ category: "link", refId: "https://newest.example", occurredAt: "2026-07-20T10:00:00.000Z" })
      )
    )
    // The jump's page is held open, so the assertions below can distinguish
    // "waited for the page" from "read IDB before it landed".
    let releasePage: (value: ListStreamContextResponse) => void = () => {}
    vi.spyOn(streamContextApi, "list")
      .mockResolvedValueOnce(listResponse({ counts: null, nextCursor: "c1" }))
      .mockImplementationOnce(
        () =>
          new Promise<ListStreamContextResponse>((resolve) => {
            releasePage = resolve
          })
      )

    renderPanel()
    await userEvent.click((await screen.findAllByRole("button", { name: /Jump to a date/ }))[0]!)
    await userEvent.click(await screen.findByText("Jump to a specific date…"))
    await userEvent.click(await screen.findByText("12"))

    // Still in flight: nothing to land on yet. If `fetchNextPage` resolved
    // before the page landed, the loop would have burned its budget against
    // stale IDB and given up here instead of waiting.
    expect(scrollToIndex).not.toHaveBeenCalled()

    releasePage(listResponse({ items: [older], counts: null }))

    await waitFor(() => expect(scrollToIndex).toHaveBeenCalledWith(2, { align: "start" }))
  })

  it("ignores a superseded jump whose pages land after a newer one", async () => {
    const scrollToIndex = vi.fn()
    vi.spyOn(streamContextListModule, "StreamContextList").mockImplementation(({ children, listRef }) => {
      if (listRef) (listRef as { current: unknown }).current = { scrollToIndex }
      return createElement(Fragment, null, children)
    })
    // [marker 20th, row, marker 12th, row] — the 12th is loaded, so a jump to it
    // needs no paging and resolves immediately.
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({ category: "link", refId: "https://newest.example", occurredAt: "2026-07-20T10:00:00.000Z" })
      ),
      cachedRow(serverItem({ category: "link", refId: "https://mid.example", occurredAt: "2026-07-12T10:00:00.000Z" })),
    ])
    // The first jump's page is held open, so it finishes AFTER the second one.
    let releasePage: (value: ListStreamContextResponse) => void = () => {}
    vi.spyOn(streamContextApi, "list")
      .mockResolvedValueOnce(listResponse({ counts: null, nextCursor: "c1" }))
      .mockImplementationOnce(
        () =>
          new Promise<ListStreamContextResponse>((resolve) => {
            releasePage = resolve
          })
      )
      .mockResolvedValue(listResponse({ counts: null }))

    renderPanel()
    await screen.findAllByRole("button", { name: /Jump to a date/ })

    // Jump 1: the 2nd — older than everything, so it pages and blocks.
    await userEvent.click((await screen.findAllByRole("button", { name: /Jump to a date/ }))[0]!)
    await userEvent.click(await screen.findByText("Jump to a specific date…"))
    await userEvent.click(await screen.findByRole("button", { name: /July 2nd/ }))

    // Jump 2: the 12th — in the loaded window, lands right away on flat index 2.
    await userEvent.click((await screen.findAllByRole("button", { name: /Jump to a date/ }))[0]!)
    await userEvent.click(await screen.findByText("Jump to a specific date…"))
    await userEvent.click(await screen.findByRole("button", { name: /July 12th/ }))
    await waitFor(() => expect(scrollToIndex).toHaveBeenCalledWith(2, { align: "start" }))

    // Now let the abandoned first jump finish. It must not move the list: the
    // user asked for the 12th last, and it would drag them to the oldest row.
    releasePage(listResponse({ counts: null }))
    await waitFor(() => expect(streamContextApi.list).toHaveBeenCalledTimes(2))

    expect(scrollToIndex.mock.calls.at(-1)).toEqual([2, { align: "start" }])
  })

  it("lists only a thread's own rows when opened on the thread", async () => {
    await db.streams.put({ id: THREAD, workspaceId: WS, type: "thread", rootStreamId: STREAM } as never)
    await db.streamContextItems.bulkPut([
      cachedRow(serverItem({ category: "link", refId: "https://root.example", detail: { title: "OnRoot" } })),
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://inthread.example",
          streamId: THREAD,
          detail: { title: "InThread" },
        })
      ),
    ])
    const list = vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse())

    renderPanel({ streamId: THREAD })

    expect(await screen.findByText("InThread")).toBeInTheDocument()
    expect(screen.queryByText("OnRoot")).not.toBeInTheDocument()
    await waitFor(() => expect(list).toHaveBeenCalledWith(WS, THREAD, expect.objectContaining({ scope: "stream" })))
  })

  it("falls back to the local path with a note when the stream is sealed", async () => {
    vi.spyOn(streamContextApi, "list").mockResolvedValue(listResponse({ counts: null, mode: "client" }))

    renderPanel()

    expect(await screen.findByText(/encrypted/i)).toBeInTheDocument()
    expect(screen.queryByLabelText("Search in this stream")).not.toBeInTheDocument()
  })

  it("renders an explicit offline boundary instead of a silent end-of-list", async () => {
    vi.spyOn(connectionStatus, "useIsOnline").mockReturnValue(false)
    await db.streamContextItems.put(
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://cached.example",
          detail: { url: "https://cached.example", title: "Cached" },
        })
      )
    )
    vi.spyOn(streamContextApi, "list").mockRejectedValue(new Error("offline"))

    renderPanel()

    expect(await screen.findByText("Cached")).toBeInTheDocument()
    const boundary = await screen.findByText(/Offline — showing what's cached/)
    expect(within(boundary.parentElement!).getByText(/reconnect/)).toBeInTheDocument()
  })
})

/**
 * The Agent chip is one control over TWO categories, and a sealed stream renders
 * it from the derive path instead of the index, so both paths are exercised —
 * one proves nothing about the other.
 */
describe("StreamContextPanel — the Agent chip", () => {
  it("indexed panel: selects both categories on one request and shows both rows", async () => {
    await db.streamContextItems.bulkPut([
      cachedRow(
        serverItem({
          category: "follow_up",
          refKind: "follow_up",
          refId: "afu_1",
          sourceMessageId: null,
          anchorEventId: "event_followup",
          snippet: "Check the staging deploy",
          detail: { note: "Check the staging deploy", status: "pending", scheduledFor: "2026-06-25T09:00:00.000Z" },
        })
      ),
      cachedRow(
        serverItem({
          category: "delegation",
          refKind: "delegation",
          refId: "deleg_1",
          sourceMessageId: null,
          anchorEventId: "event_delegation",
          detail: { title: "Run the migration locally", status: "open" },
        })
      ),
      cachedRow(
        serverItem({
          category: "link",
          refId: "https://a.example",
          detail: { url: "https://a.example", title: "Alpha" },
        })
      ),
    ])
    const list = vi
      .spyOn(streamContextApi, "list")
      .mockResolvedValue(listResponse({ counts: { ...EMPTY_COUNTS, link: 1, delegation: 1, follow_up: 1 } }))

    renderPanel()

    const chip = await screen.findByRole("button", { name: /^Agent/ })
    expect(chip.textContent).toBe("Agent2")

    await userEvent.click(chip)

    expect(screen.getByText("Check the staging deploy")).toBeInTheDocument()
    expect(screen.getByText("Run the migration locally")).toBeInTheDocument()
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument()
    await waitFor(() => expect(list.mock.calls.at(-1)?.[2]).toMatchObject({ categories: ["follow_up", "delegation"] }))
  })

  it("indexed panel: an agent deep link survives the arrival of server counts", async () => {
    await db.streamContextItems.put(
      cachedRow(
        serverItem({
          category: "follow_up",
          refKind: "follow_up",
          refId: "afu_1",
          sourceMessageId: null,
          anchorEventId: "event_followup",
          snippet: "Check the staging deploy",
          detail: { note: "Check the staging deploy", status: "pending", scheduledFor: "2026-06-25T09:00:00.000Z" },
        })
      )
    )
    vi.spyOn(streamContextApi, "list").mockResolvedValue(
      listResponse({ counts: { ...EMPTY_COUNTS, link: 4, follow_up: 1 } })
    )

    renderPanel({ filter: "agent" })

    expect(await screen.findByText("Check the staging deploy")).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole("button", { name: /^Agent/ })).toHaveAttribute("aria-pressed", "true"))
  })
})
