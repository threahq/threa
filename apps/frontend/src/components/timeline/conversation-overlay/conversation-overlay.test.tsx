import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useMemo } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ConversationMapConversation, ConversationWithStaleness, StreamConversationMap } from "@threahq/types"
import { StreamTypes } from "@threahq/types"
import { act, cleanup, fireEvent, render, screen, userEvent, waitFor, within } from "@/test"
import { ServicesProvider } from "@/contexts"
import { formatISODate } from "@/lib/dates"
import { clearStreams, seedStream } from "@/test/workspace-rows"
import { ConversationOverlayPanel, ConversationOverlayRow } from "./conversation-overlay"
import { useConversationOverlay, type LoadedTimelineMessage } from "./use-conversation-overlay"
import type { JumpResult } from "./jump"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_design"
const CONVERSATION_COUNT = 60

const pad = (n: number) => String(n).padStart(2, "0")
const conversationId = (n: number) => `conv_${pad(n)}`
const title = (n: number) => `Topic ${pad(n)}`

function startOf(n: number): string {
  return new Date(2026, 6, 1 + n, 12).toISOString()
}

function memberIds(n: number): string[] {
  return [`msg_${pad(n)}_a`, `msg_${pad(n)}_b`, `msg_${pad(n)}_c`]
}

function mapRow(n: number): ConversationMapConversation {
  return {
    id: conversationId(n),
    streamId: STREAM_ID,
    topicSummary: title(n),
    topicSummaryRevision: 1,
    status: "active",
    createdAt: startOf(n),
    lastActivityAt: startOf(n),
    messageCount: 3,
  }
}

function member(n: number): ConversationWithStaleness {
  return {
    ...mapRow(n),
    workspaceId: WORKSPACE_ID,
    messageIds: memberIds(n),
    participantIds: [],
    secondaryMessageIds: [],
    summary: null,
    completenessScore: 1,
    confidence: 0.5,
    parentConversationId: null,
    updatedAt: startOf(n),
    temporalStaleness: 0,
    effectiveCompleteness: 1,
  }
}

const allNumbers = Array.from({ length: CONVERSATION_COUNT }, (_, n) => n)

const streamMap: StreamConversationMap = {
  conversations: [
    ...allNumbers.map(mapRow),
    { ...mapRow(99), id: "conv_thread", streamId: "stream_thread", topicSummary: "In a thread" },
  ],
  days: allNumbers.map((n) => ({
    day: formatISODate(new Date(startOf(n))),
    conversationId: conversationId(n),
    count: 3,
    firstMessageId: memberIds(n)[0],
  })),
}

const recentlyActive = allNumbers.slice(-50).map(member)

function loaded(...numbers: number[]): LoadedTimelineMessage[] {
  return numbers.flatMap((n) =>
    memberIds(n).map((messageId, i) => ({
      messageId,
      createdAt: new Date(Date.parse(startOf(n)) + i * 60_000).toISOString(),
    }))
  )
}

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  readonly observed = new Set<Element>()
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.instances.push(this)
  }
  observe(element: Element) {
    this.observed.add(element)
  }
  unobserve(element: Element) {
    this.observed.delete(element)
  }
  disconnect() {
    this.observed.clear()
  }
  show(visibleMessageIds: ReadonlySet<string>) {
    const entries = [...this.observed].map(
      (target) =>
        ({ target, isIntersecting: visibleMessageIds.has(target.textContent ?? "") }) as IntersectionObserverEntry
    )
    this.callback(entries, this as unknown as IntersectionObserver)
  }
}

async function rowsObserved(count: number) {
  await waitFor(() =>
    expect(FakeIntersectionObserver.instances.some((observer) => observer.observed.size === count)).toBe(true)
  )
}

function scrollTimelineTo(...numbers: number[]) {
  const visible = new Set(loaded(...numbers).map((message) => message.messageId))
  act(() => {
    for (const observer of FakeIntersectionObserver.instances) observer.show(visible)
  })
}

function Timeline({
  loadedMessages,
  jumpToMessage,
  cancelJump,
}: {
  loadedMessages: LoadedTimelineMessage[]
  jumpToMessage: (messageId: string) => Promise<JumpResult>
  cancelJump: () => void
}) {
  const { context, inViewConversations, list } = useConversationOverlay({
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    enabled: true,
    loadedMessages,
  })
  const reveal = useMemo(() => ({ kind: "timeline" as const, jumpToMessage, cancelJump }), [jumpToMessage, cancelJump])
  if (!context) return null
  return (
    <>
      <ConversationOverlayPanel
        overlay={context}
        list={list}
        reveal={reveal}
        workspaceId={WORKSPACE_ID}
        streamId={STREAM_ID}
        inViewConversations={inViewConversations}
        onClose={() => {}}
      />
      {loadedMessages.map((message) => (
        <ConversationOverlayRow
          key={message.messageId}
          overlay={context}
          annotation={{
            conversationId: context.model.conversationIdByMessageId.get(message.messageId) ?? null,
            blockStart: false,
          }}
          messageId={message.messageId}
          messageCreatedAt={message.createdAt}
          workspaceId={WORKSPACE_ID}
        >
          <p>{message.messageId}</p>
        </ConversationOverlayRow>
      ))}
    </>
  )
}

const readMember = async (_workspaceId: string, id: string) => member(Number(id.slice("conv_".length)))

function renderTimeline({
  loadedMessages = loaded(56, 57, 58, 59),
  getStreamMap = vi.fn(async () => streamMap),
  getById = vi.fn(readMember),
  jumpToMessage = vi.fn(async (_messageId: string): Promise<JumpResult> => "shown"),
}: {
  loadedMessages?: LoadedTimelineMessage[]
  getStreamMap?: ReturnType<typeof vi.fn>
  getById?: ReturnType<typeof vi.fn>
  jumpToMessage?: (messageId: string) => Promise<JumpResult>
} = {}) {
  const listByStream = vi.fn(async () => recentlyActive)
  const cancelJump = vi.fn<() => void>()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ServicesProvider services={{ conversations: { listByStream, getStreamMap, getById } as never }}>
        <Timeline loadedMessages={loadedMessages} jumpToMessage={jumpToMessage} cancelJump={cancelJump} />
      </ServicesProvider>
    </QueryClientProvider>
  )
  return { jumpToMessage, cancelJump, getById, getStreamMap, queryClient }
}

function panel() {
  return within(screen.getByRole("region", { name: "Conversations" }))
}

function conversationRow(n: number) {
  return panel().getByRole("button", { name: new RegExp(`^${title(n)}`) })
}

function litTitles() {
  return [...screen.getByRole("region", { name: "Conversations" }).querySelectorAll('[data-in-view="true"]')].map(
    (row) => row.querySelector("[title]")?.getAttribute("title")
  )
}

function monthButton(name: string) {
  return within(panel().getByRole("group", { name })).getAllByRole("button")[0]!
}

beforeEach(async () => {
  FakeIntersectionObserver.instances = []
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver)
  await clearStreams()
  await seedStream(WORKSPACE_ID, STREAM_ID, { type: StreamTypes.CHANNEL, slug: "design", displayName: "design" })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("ConversationOverlayPanel on the Timeline", () => {
  it("should list every conversation of a stream with more than 50, with those on screen lit", async () => {
    renderTimeline()

    expect(await screen.findByRole("heading", { name: "60 conversations in #design" })).toBeInTheDocument()
    await rowsObserved(12)
    scrollTimelineTo(58, 59)

    expect({
      months: panel()
        .getAllByRole("button", { expanded: false })
        .map((button) => button.textContent),
      lit: litTitles(),
      threadConversation: panel().queryByText("In a thread"),
    }).toEqual({
      months: ["July 202631", "August 202613"],
      lit: [title(58), title(59)],
      threadConversation: null,
    })
    expect(conversationRow(44)).toBeInTheDocument()
    expect(panel().queryByRole("button", { name: /^Topic 43/ })).toBeNull()
  })

  it("should tint and light a loaded message of a conversation outside the 50 most recently active", async () => {
    const { getById } = renderTimeline({ loadedMessages: loaded(3) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await waitFor(() => expect(getById).toHaveBeenCalledWith(WORKSPACE_ID, conversationId(3)))

    await rowsObserved(3)
    scrollTimelineTo(3)

    expect({ lit: litTitles(), july: monthButton("July 2026").getAttribute("aria-expanded") }).toEqual({
      lit: [title(3)],
      july: "true",
    })
  })

  it("should read at most four older conversations at a time while resolving loaded history", async () => {
    const answers: Array<() => void> = []
    const getById = vi.fn(
      (workspaceId: string, id: string) =>
        new Promise((resolve) => answers.push(() => resolve(readMember(workspaceId, id))))
    )
    renderTimeline({ loadedMessages: loaded(0, 1, 2, 3, 4, 5, 6, 7, 8, 9), getById })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await waitFor(() => expect(getById).toHaveBeenCalledTimes(4))

    await act(async () => answers.splice(0, 2).forEach((answer) => answer()))
    await waitFor(() => expect(getById).toHaveBeenCalledTimes(6))
    await act(async () => {
      while (answers.length > 0) answers.splice(0).forEach((answer) => answer())
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(getById.mock.calls.map(([, id]) => id)).toEqual(allNumbers.slice(0, 10).map(conversationId))
    )
  })

  it("should keep opened months and the find text when the panel folds to its pill and back", async () => {
    const user = userEvent.setup()
    renderTimeline()
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await user.click(monthButton("July 2026"))
    await user.type(panel().getByRole("searchbox", { name: "Find a conversation" }), "topic 1")

    await user.click(panel().getByRole("button", { name: "Collapse conversations panel" }))
    await user.click(screen.getByRole("button", { name: "Show conversations in view" }))

    expect((panel().getByRole("searchbox", { name: "Find a conversation" }) as HTMLInputElement).value).toBe("topic 1")
    await user.clear(panel().getByRole("searchbox", { name: "Find a conversation" }))
    expect(monthButton("July 2026")).toHaveAttribute("aria-expanded", "true")
  })

  it("should open the month scrolled into, keep a month closed by hand shut while it stays on screen, and fold nothing back", async () => {
    const user = userEvent.setup()
    renderTimeline({ loadedMessages: loaded(3, 40) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await waitFor(() => expect(panel().queryByText(/^August 2026/)).toBeInTheDocument())
    await rowsObserved(6)

    scrollTimelineTo(40)
    expect(monthButton("August 2026")).toHaveAttribute("aria-expanded", "true")

    await user.click(monthButton("August 2026"))
    scrollTimelineTo(40)
    expect(monthButton("August 2026")).toHaveAttribute("aria-expanded", "false")

    scrollTimelineTo(3)
    expect({
      july: monthButton("July 2026").getAttribute("aria-expanded"),
      august: monthButton("August 2026").getAttribute("aria-expanded"),
    }).toEqual({ july: "true", august: "false" })

    scrollTimelineTo(40)
    expect({
      july: monthButton("July 2026").getAttribute("aria-expanded"),
      august: monthButton("August 2026").getAttribute("aria-expanded"),
    }).toEqual({ july: "true", august: "true" })

    await user.click(monthButton("July 2026"))
    expect(monthButton("July 2026")).toHaveAttribute("aria-expanded", "false")
    await user.click(monthButton("July 2026"))
    expect(monthButton("July 2026")).toHaveAttribute("aria-expanded", "true")
  })

  it("should narrow the list as the person types, open months holding matches, and restore it when cleared", async () => {
    const user = userEvent.setup()
    renderTimeline()
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    const find = panel().getByRole("searchbox", { name: "Find a conversation" })
    expect(find).not.toHaveFocus()

    await user.type(find, "TOPIC 0")
    expect(
      panel()
        .getAllByRole("button", { pressed: false })
        .map((row) => row.getAttribute("title"))
    ).toEqual(allNumbers.slice(0, 10).map(title))
    expect(monthButton("July 2026")).toHaveAttribute("aria-expanded", "true")

    await user.clear(find)
    await user.type(find, "nothing like this")
    expect(panel().getByText("No conversations match")).toBeInTheDocument()

    await user.keyboard("{Escape}")
    expect({
      query: (find as HTMLInputElement).value,
      july: monthButton("July 2026").getAttribute("aria-expanded"),
    }).toEqual({ query: "", july: "false" })
    expect(conversationRow(59)).toBeInTheDocument()
  })

  it("should keep the find box while it holds text after the list shrinks below the size that offers it", async () => {
    const user = userEvent.setup()
    const { queryClient } = renderTimeline()
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    const find = () => panel().queryByRole("searchbox", { name: "Find a conversation" })
    await user.type(find()!, "nothing like this")

    const kept = new Set(allNumbers.slice(0, 8).map(conversationId))
    act(() =>
      queryClient.setQueriesData({ queryKey: ["conversations"] }, (old: unknown) => {
        if (Array.isArray(old)) return old.filter((c: { id: string }) => kept.has(c.id))
        const map = old as StreamConversationMap | undefined
        if (!map?.conversations) return old
        return {
          conversations: map.conversations.filter((c) => kept.has(c.id)),
          days: map.days.filter((d) => kept.has(d.conversationId)),
        }
      })
    )
    await screen.findByRole("heading", { name: "8 conversations in #design" })
    const whileFinding = {
      find: (find() as HTMLInputElement | null)?.value,
      empty: panel().queryByText("No conversations match") !== null,
    }
    await user.clear(find()!)

    expect({ whileFinding, cleared: find() }).toEqual({
      whileFinding: { find: "nothing like this", empty: true },
      cleared: null,
    })
  })

  it("should match titles regardless of case and accents", async () => {
    const user = userEvent.setup()
    const accented: StreamConversationMap = {
      ...streamMap,
      conversations: streamMap.conversations.map((c) =>
        c.id === conversationId(5) ? { ...c, topicSummary: "Café opening" } : c
      ),
    }
    renderTimeline({ getStreamMap: vi.fn(async () => accented) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })

    await user.type(panel().getByRole("searchbox", { name: "Find a conversation" }), "cafe")

    expect(
      panel()
        .getAllByRole("button", { pressed: false })
        .map((row) => row.getAttribute("title"))
    ).toEqual(["Café opening"])
  })

  it("should jump to the first message of a conversation that is not loaded, and only on a click", async () => {
    const user = userEvent.setup()
    const { jumpToMessage } = renderTimeline()
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await rowsObserved(12)
    scrollTimelineTo(59)
    await user.type(panel().getByRole("searchbox", { name: "Find a conversation" }), "topic")
    await user.clear(panel().getByRole("searchbox", { name: "Find a conversation" }))
    await user.click(monthButton("July 2026"))
    expect(jumpToMessage).not.toHaveBeenCalled()

    await user.click(conversationRow(58))
    expect(jumpToMessage).not.toHaveBeenCalled()

    await user.click(conversationRow(5))
    expect(vi.mocked(jumpToMessage).mock.calls).toEqual([[memberIds(5)[0]]])
    expect(conversationRow(5)).toHaveAttribute("aria-pressed", "true")
  })

  it("should show progress on the row while its first message loads and say in place when it cannot", async () => {
    const user = userEvent.setup()
    let settle: (result: JumpResult) => void = () => {}
    renderTimeline({ jumpToMessage: () => new Promise<JumpResult>((resolve) => (settle = resolve)) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await user.click(monthButton("July 2026"))

    await user.click(conversationRow(5))
    const pending = {
      busy: conversationRow(5).getAttribute("aria-busy"),
      progress: within(conversationRow(5)).queryByLabelText("Loading its first message") !== null,
    }
    await act(async () => settle("unreachable"))

    expect({
      pending,
      busy: conversationRow(5).getAttribute("aria-busy"),
      said: within(conversationRow(5)).getByRole("status").textContent,
    }).toEqual({
      pending: { busy: "true", progress: true },
      busy: "false",
      said: "Couldn't load this conversation",
    })
  })

  it("should cancel a row's pending jump when the row is pressed again", async () => {
    const user = userEvent.setup()
    const { cancelJump } = renderTimeline({ jumpToMessage: () => new Promise<JumpResult>(() => {}) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await user.click(monthButton("July 2026"))

    await user.click(conversationRow(5))
    const pending = cancelJump.mock.calls.length
    await user.click(conversationRow(5))

    expect({
      pending,
      cancelled: cancelJump.mock.calls.length,
      busy: conversationRow(5).getAttribute("aria-busy"),
    }).toEqual({ pending: 0, cancelled: 1, busy: "false" })
  })

  it("should cancel a row's pending jump when another conversation is focused", async () => {
    const user = userEvent.setup()
    const { cancelJump } = renderTimeline({ jumpToMessage: () => new Promise<JumpResult>(() => {}) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await user.click(monthButton("July 2026"))

    await user.click(conversationRow(5))
    await user.click(conversationRow(58))

    expect({ cancelled: cancelJump.mock.calls.length, busy: conversationRow(5).getAttribute("aria-busy") }).toEqual({
      cancelled: 1,
      busy: "false",
    })
  })

  it("should unfocus a row whose jump failed when it is pressed, and try again when it is pressed once more", async () => {
    const user = userEvent.setup()
    const jumpToMessage = vi.fn<(messageId: string) => Promise<JumpResult>>().mockResolvedValue("unreachable")
    renderTimeline({ jumpToMessage })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await user.click(monthButton("July 2026"))
    await user.click(conversationRow(5))
    await within(conversationRow(5)).findByRole("status")

    await user.click(conversationRow(5))
    const unfocused = {
      pressed: conversationRow(5).getAttribute("aria-pressed"),
      said: within(conversationRow(5)).queryByRole("status"),
    }
    await user.click(conversationRow(5))

    expect({
      unfocused,
      pressed: conversationRow(5).getAttribute("aria-pressed"),
      jumps: jumpToMessage.mock.calls,
    }).toEqual({
      unfocused: { pressed: "false", said: null },
      pressed: "true",
      jumps: [[memberIds(5)[0]], [memberIds(5)[0]]],
    })
  })

  it("should show the conversations on screen while the whole list loads", async () => {
    let answer: (map: StreamConversationMap) => void = () => {}
    renderTimeline({ getStreamMap: vi.fn(() => new Promise<StreamConversationMap>((resolve) => (answer = resolve))) })
    await rowsObserved(12)
    scrollTimelineTo(59)

    expect({
      heading: panel().getByRole("heading").textContent,
      rows: panel()
        .getAllByRole("button", { pressed: false })
        .map((row) => row.getAttribute("title")),
      loading: panel().queryByText("Loading all conversations…") !== null,
    }).toEqual({ heading: "Conversations in view", rows: [title(59)], loading: true })

    await act(async () => answer(streamMap))
    expect(await screen.findByRole("heading", { name: "60 conversations in #design" })).toBeInTheDocument()
  })

  it("should say in place when the whole list cannot load, keep the on-screen list, and retry", async () => {
    const user = userEvent.setup()
    const getStreamMap = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(streamMap)
    renderTimeline({ getStreamMap })
    await rowsObserved(12)
    scrollTimelineTo(59)

    const alert = await panel().findByRole("alert")
    expect({ alert: alert.textContent, row: conversationRow(59).getAttribute("title") }).toEqual({
      alert: "Couldn't load all conversationsRetry",
      row: title(59),
    })

    await user.click(within(alert).getByRole("button", { name: "Retry" }))
    expect(await screen.findByRole("heading", { name: "60 conversations in #design" })).toBeInTheDocument()
  })
})

describe("Following the reader in the list", () => {
  function trackListScroll() {
    const scroller = conversationRow(59).closest<HTMLElement>(".overflow-y-auto")!
    const tops: number[] = []
    let top = 0
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value
        tops.push(value)
      },
    })
    return { scroller, tops }
  }

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return DOMRect.fromRect({ y: this.dataset.inView === "true" ? 600 : 0, height: 20 })
    })
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300)
  })

  async function renderScrolledAway() {
    renderTimeline({ loadedMessages: loaded(3, 59) })
    await screen.findByRole("heading", { name: "60 conversations in #design" })
    await rowsObserved(6)
    scrollTimelineTo(59)
    return trackListScroll()
  }

  it("should bring the conversation on screen into the list when the person scrolls the timeline", async () => {
    const { tops } = await renderScrolledAway()

    fireEvent.wheel(document.body)
    scrollTimelineTo(3)

    expect(tops).toEqual([600])
  })

  it("should leave the list where it is when what is on screen changes without the person scrolling", async () => {
    const { tops } = await renderScrolledAway()

    scrollTimelineTo(3)

    expect(tops).toEqual([])
  })

  it.each([
    ["the pointer rests on the list", (scroller: HTMLElement) => fireEvent.pointerEnter(scroller)],
    ["the list was just touched", (scroller: HTMLElement) => fireEvent.touchMove(scroller)],
    ["the list was just scrolled", (scroller: HTMLElement) => fireEvent.scroll(scroller)],
    [
      "the find box has focus",
      () => act(() => panel().getByRole("searchbox", { name: "Find a conversation" }).focus()),
    ],
  ])("should leave the list where it is while %s", async (_case, use) => {
    const { scroller, tops } = await renderScrolledAway()

    use(scroller)
    fireEvent.wheel(document.body)
    scrollTimelineTo(3)

    expect(tops).toEqual([])
  })
})
