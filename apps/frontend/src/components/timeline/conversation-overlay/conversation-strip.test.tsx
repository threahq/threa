import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useLayoutEffect, useMemo, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ConversationMapConversation, ConversationWithStaleness, StreamConversationMap } from "@threahq/types"
import { StreamTypes } from "@threahq/types"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@/test"
import { ServicesProvider } from "@/contexts"
import { clearStreams, seedStream, seedWorkspaceUser } from "@/test/workspace-rows"
import { ConversationOverlayPanel, type ConversationReveal } from "./conversation-overlay"
import { useConversationOverlay } from "./use-conversation-overlay"
import { STRIP_KEY_SETTLE_MS, type StripItemDetail, type TimelineStripSource } from "./conversation-strip"
import { STRIP_BAR_PITCH, STRIP_LABEL_PX, STRIP_TICK_PITCH, type StripItem } from "./strip-model"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_design"
const AUTHOR_ID = "user_mira"
const LOADED_DAY = "2026-12-12"
const OLDER_DAY = "2026-11-02"

const conversations = [
  { id: "conv_a", title: "Cabin weekend", messageIds: ["m1", "m3"] },
  { id: "conv_b", title: "Concert tickets", messageIds: ["m2"] },
  { id: "conv_c", title: "Book swap", messageIds: ["old_c"] },
]

function mapRow(n: number): ConversationMapConversation {
  const conversation = conversations[n]
  return {
    id: conversation.id,
    streamId: STREAM_ID,
    topicSummary: conversation.title,
    topicSummaryRevision: 1,
    status: "active",
    createdAt: new Date(Date.UTC(2026, 9, 1 + n)).toISOString(),
    lastActivityAt: new Date(Date.UTC(2026, 11, 12)).toISOString(),
    messageCount: conversation.messageIds.length + 3,
  }
}

function member(n: number): ConversationWithStaleness {
  return {
    ...mapRow(n),
    workspaceId: WORKSPACE_ID,
    messageIds: conversations[n].messageIds,
    participantIds: [],
    secondaryMessageIds: [],
    summary: null,
    completenessScore: 1,
    confidence: 0.5,
    parentConversationId: null,
    updatedAt: mapRow(n).createdAt,
    temporalStaleness: 0,
    effectiveCompleteness: 1,
  }
}

const streamMap: StreamConversationMap = {
  conversations: conversations.map((_, n) => mapRow(n)),
  days: [
    { day: "2026-11-01", conversationId: "conv_a", count: 4, firstMessageId: "old_a" },
    { day: "2026-11-01", conversationId: "conv_b", count: 2, firstMessageId: "old_b" },
    { day: "2026-11-02", conversationId: "conv_c", count: 1, firstMessageId: "old_c" },
    { day: LOADED_DAY, conversationId: "conv_a", count: 2, firstMessageId: "m1" },
    { day: LOADED_DAY, conversationId: "conv_b", count: 1, firstMessageId: "m2" },
  ],
}

const ITEM_MESSAGE_IDS = [null, "m1", "m2", "m3", "m4"] as const
const SNIPPETS: Record<string, string> = {
  m1: "Shall we book the **cabin**?",
  m2: "Tickets went on sale",
  m3: "Friday works",
  m4: "Unrelated aside",
}

const BAR_1_NOV_Y = STRIP_LABEL_PX + 1
const BAR_2_NOV_Y = STRIP_LABEL_PX + STRIP_BAR_PITCH + 1
const TICKS_TOP = 2 * STRIP_LABEL_PX + 2 * STRIP_BAR_PITCH
const tickY = (n: number) => TICKS_TOP + (n - 1) * STRIP_TICK_PITCH + 1

function fakeTimeline() {
  const listeners = new Set<() => void>()
  const viewport = { first: 1, last: 2 }
  const describeItem = (index: number): StripItemDetail | null => {
    const messageId = ITEM_MESSAGE_IDS[index]
    if (!messageId) return null
    return {
      actorId: AUTHOR_ID,
      actorType: "user",
      markdown: SNIPPETS[messageId],
      createdAt: new Date(2026, 11, 12, 9, index).toISOString(),
    }
  }
  return {
    viewport,
    loadOlder: () => {},
    scrollToItem: vi.fn<(index: number) => void>(),
    scrollByScreen: vi.fn<(direction: -1 | 1) => void>(),
    goToDay: vi.fn<(day: string) => void>(),
    goToPresent: vi.fn<() => void>(),
    describeItem,
    listeners,
    scrollTo(first: number, last: number) {
      viewport.first = first
      viewport.last = last
      act(() => {
        for (const listener of listeners) listener()
      })
    },
  }
}

type FakeTimeline = ReturnType<typeof fakeTimeline>

function Timeline({ timeline, view }: { timeline: FakeTimeline; view: "timeline" | "board" }) {
  const { context, inViewConversations, list } = useConversationOverlay({
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    enabled: true,
  })
  const model = context?.model
  const [olderLoaded, setOlderLoaded] = useState(false)
  useLayoutEffect(() => {
    timeline.loadOlder = () => act(() => setOlderLoaded(true))
  }, [timeline])
  const reveal = useMemo<ConversationReveal>(() => {
    if (view === "board") return { kind: "board", revealCard: async () => "shown" as const }
    const older: StripItem[] = olderLoaded
      ? [
          { kind: "other", day: OLDER_DAY },
          { kind: "message", messageId: "old_c", day: OLDER_DAY, conversationId: "conv_c", length: 10 },
        ]
      : []
    const loaded: StripItem[] = ITEM_MESSAGE_IDS.map((messageId) =>
      messageId === null
        ? { kind: "other", day: LOADED_DAY }
        : {
            kind: "message",
            messageId,
            day: LOADED_DAY,
            conversationId: model?.conversationIdByMessageId.get(messageId) ?? null,
            length: SNIPPETS[messageId].length,
          }
    )
    const items = [...older, ...loaded]
    const strip: TimelineStripSource = {
      items,
      readViewport: () => ({ ...timeline.viewport }),
      subscribeViewport: (listener) => {
        timeline.listeners.add(listener)
        return () => timeline.listeners.delete(listener)
      },
      scrollToItem: timeline.scrollToItem,
      scrollByScreen: timeline.scrollByScreen,
      goToDay: timeline.goToDay,
      goToPresent: timeline.goToPresent,
      describeItem: timeline.describeItem,
    }
    return { kind: "timeline", jumpToMessage: () => {}, strip }
  }, [view, model, timeline, olderLoaded])
  if (!context) return null
  return (
    <ConversationOverlayPanel
      overlay={context}
      list={list}
      reveal={reveal}
      workspaceId={WORKSPACE_ID}
      streamId={STREAM_ID}
      inViewConversations={inViewConversations}
      onClose={() => {}}
    />
  )
}

function renderPanel(view: "timeline" | "board" = "timeline") {
  const timeline = fakeTimeline()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ServicesProvider
        services={{
          conversations: {
            listByStream: vi.fn(async () => conversations.map((_, n) => member(n))),
            getStreamMap: vi.fn(async () => streamMap),
            getById: vi.fn(),
          } as never,
        }}
      >
        <Timeline timeline={timeline} view={view} />
      </ServicesProvider>
    </QueryClientProvider>
  )
  return timeline
}

async function strip() {
  await screen.findByRole("heading", { name: "#design · 3 conversations" })
  const slider = await screen.findByRole("slider", { name: "Stream map" })
  await waitFor(() => expect(slider).toHaveAttribute("aria-valuetext"))
  return slider
}

function tip() {
  return screen.queryByTestId("conversation-strip-tip")
}

function band() {
  const element = screen.getByTestId("conversation-strip-band")
  return { transform: element.style.transform, height: element.style.height, visibility: element.style.visibility }
}

function hotRows() {
  const panel = screen.getByRole("region", { name: "Conversations" })
  return [...panel.querySelectorAll('[data-strip-hot="true"] button[aria-pressed]')].map((row) =>
    row.getAttribute("title")
  )
}

class InertIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(async () => {
  vi.stubGlobal("IntersectionObserver", InertIntersectionObserver)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300)
  Element.prototype.setPointerCapture ??= () => {}
  await clearStreams()
  await seedStream(WORKSPACE_ID, STREAM_ID, { type: StreamTypes.CHANNEL, slug: "design", displayName: "design" })
  await seedWorkspaceUser(WORKSPACE_ID, AUTHOR_ID, "Mira")
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("ConversationStrip on the Timeline", () => {
  it("should scroll the timeline to a loaded message when its tick is clicked", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: tickY(2), pointerId: 1 })
    fireEvent.pointerUp(slider, { clientY: tickY(2), pointerId: 1 })

    expect({ scrolled: timeline.scrollToItem.mock.calls, jumped: timeline.goToDay.mock.calls }).toEqual({
      scrolled: [[2]],
      jumped: [],
    })
  })

  it("should jump once to an older day when its bar is clicked", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })

    expect({ scrolled: timeline.scrollToItem.mock.calls, jumped: timeline.goToDay.mock.calls }).toEqual({
      scrolled: [],
      jumped: [["2026-11-01"]],
    })
  })

  it("should not ask for unloaded days while dragging across them, and jump where the drag is released", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: BAR_2_NOV_Y, pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: BAR_2_NOV_Y, pointerId: 1 })
    const whileDragging = { jumped: [...timeline.goToDay.mock.calls], tip: tip()?.textContent }
    fireEvent.pointerUp(slider, { clientY: BAR_2_NOV_Y, pointerId: 1 })

    expect({ whileDragging, afterRelease: timeline.goToDay.mock.calls }).toEqual({
      whileDragging: { jumped: [], tip: expect.stringContaining("Book swap") },
      afterRelease: [["2026-11-02"]],
    })
  })

  it("should scrub the timeline through loaded messages while dragging", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: tickY(1), pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: tickY(3), pointerId: 1 })
    await waitFor(() => expect(timeline.scrollToItem).toHaveBeenLastCalledWith(3))
    fireEvent.pointerUp(slider, { clientY: tickY(3), pointerId: 1 })

    expect({ scrolled: timeline.scrollToItem.mock.calls, jumped: timeline.goToDay.mock.calls }).toEqual({
      scrolled: [[1], [3]],
      jumped: [],
    })
  })

  it("should place the band over the messages on screen and follow the timeline", async () => {
    const timeline = renderPanel()
    await strip()
    expect(band()).toEqual({
      transform: `translateY(${TICKS_TOP}px)`,
      height: `${2 * STRIP_TICK_PITCH}px`,
      visibility: "visible",
    })

    timeline.scrollTo(2, 4)

    await waitFor(() =>
      expect(band()).toEqual({
        transform: `translateY(${TICKS_TOP + STRIP_TICK_PITCH}px)`,
        height: `${3 * STRIP_TICK_PITCH}px`,
        visibility: "visible",
      })
    )
    expect({
      valueText: screen.getByRole("slider", { name: "Stream map" }).getAttribute("aria-valuetext"),
      moved: [
        ...timeline.scrollToItem.mock.calls,
        ...timeline.goToDay.mock.calls,
        ...timeline.scrollByScreen.mock.calls,
      ],
    }).toEqual({ valueText: "Saturday, December 12, 2 conversations", moved: [] })
  })

  it("should step by screen inside the loaded window and by day outside it, asking for the day once keys settle", async () => {
    const timeline = renderPanel()
    const slider = await strip()
    slider.focus()

    fireEvent.keyDown(slider, { key: "ArrowDown" })
    vi.useFakeTimers()
    fireEvent.keyDown(slider, { key: "ArrowUp" })
    const firstStep = slider.getAttribute("aria-valuetext")
    fireEvent.keyDown(slider, { key: "ArrowUp" })
    const secondStep = slider.getAttribute("aria-valuetext")
    const beforeSettling = [...timeline.goToDay.mock.calls]
    act(() => vi.advanceTimersByTime(STRIP_KEY_SETTLE_MS))
    fireEvent.keyDown(slider, { key: "End" })

    expect({
      screens: timeline.scrollByScreen.mock.calls,
      firstStep,
      secondStep,
      beforeSettling,
      jumped: timeline.goToDay.mock.calls,
      present: timeline.goToPresent.mock.calls.length,
    }).toEqual({
      screens: [[1]],
      firstStep: "Monday, November 2, 1 conversation",
      secondStep: "Sunday, November 1, 2 conversations",
      beforeSettling: [],
      jumped: [["2026-11-01"]],
      present: 1,
    })
  })

  it("should preview a message with its author and snippet, and highlight its conversation without moving anything", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerMove(slider, { clientY: tickY(1), pointerId: 1, pointerType: "mouse" })

    const preview = within(await screen.findByTestId("conversation-strip-tip"))
    await preview.findByText("Mira")
    expect({
      day: preview.getByText(/^Saturday, December 12/) !== null,
      conversation: preview.getByText("Cabin weekend") !== null,
      author: preview.getByText("Mira") !== null,
      snippet: preview.getByText("Shall we book the cabin?") !== null,
      hot: hotRows(),
      moved: [
        ...timeline.scrollToItem.mock.calls,
        ...timeline.goToDay.mock.calls,
        ...timeline.scrollByScreen.mock.calls,
      ],
    }).toEqual({ day: true, conversation: true, author: true, snippet: true, hot: ["Cabin weekend"], moved: [] })
  })

  it("should preview an older day with its conversations and counts", async () => {
    renderPanel()
    const slider = await strip()

    fireEvent.pointerMove(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "mouse" })

    const preview = await screen.findByTestId("conversation-strip-tip")
    expect(preview.textContent).toBe("Sunday, November 16 messagesCabin weekend4Concert tickets2")
    expect(hotRows()).toEqual(["Cabin weekend", "Concert tickets"])
  })
})

describe("ConversationStrip gestures", () => {
  it("should keep a drag on the layout it started with when older messages load under the pointer", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: tickY(1), pointerId: 1 })
    Object.assign(timeline.viewport, { first: 3, last: 4 })
    timeline.loadOlder()
    const bandWhileDragging = band().transform
    fireEvent.pointerMove(slider, { clientY: tickY(3), pointerId: 1 })
    await waitFor(() => expect(timeline.scrollToItem).toHaveBeenCalledTimes(2))
    fireEvent.pointerUp(slider, { clientY: tickY(3), pointerId: 1 })
    const grownTicksTop = 3 * STRIP_LABEL_PX + STRIP_BAR_PITCH + STRIP_TICK_PITCH

    expect({
      scrolled: timeline.scrollToItem.mock.calls,
      jumped: timeline.goToDay.mock.calls,
      bandWhileDragging,
      bandAfterRelease: band().transform,
    }).toEqual({
      scrolled: [[1], [5]],
      jumped: [],
      bandWhileDragging: `translateY(${TICKS_TOP}px)`,
      bandAfterRelease: `translateY(${grownTicksTop}px)`,
    })
  })

  it("should ignore modifier clicks, other buttons and a second finger", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: tickY(2), pointerId: 1, ctrlKey: true })
    fireEvent.pointerUp(slider, { clientY: tickY(2), pointerId: 1 })
    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 2, button: 2 })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 2 })
    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 3, pointerType: "touch" })
    fireEvent.pointerDown(slider, { clientY: tickY(2), pointerId: 4, pointerType: "touch" })
    fireEvent.pointerMove(slider, { clientY: tickY(2), pointerId: 4, pointerType: "touch" })
    fireEvent.pointerUp(slider, { clientY: tickY(2), pointerId: 4, pointerType: "touch" })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 3, pointerType: "touch" })

    expect({ scrolled: timeline.scrollToItem.mock.calls, jumped: timeline.goToDay.mock.calls }).toEqual({
      scrolled: [],
      jumped: [["2026-11-01"]],
    })
  })

  it("should jump nowhere when a drag over older days is cancelled or loses its pointer", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    fireEvent.pointerCancel(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    fireEvent.pointerDown(slider, { clientY: BAR_2_NOV_Y, pointerId: 2 })
    fireEvent.lostPointerCapture(slider, { clientY: BAR_2_NOV_Y, pointerId: 2 })
    fireEvent.pointerUp(slider, { clientY: BAR_2_NOV_Y, pointerId: 2 })

    expect({ jumped: timeline.goToDay.mock.calls, tip: tip() }).toEqual({ jumped: [], tip: null })
  })
})

describe("ConversationStrip in Board view", () => {
  it("should not show a strip", async () => {
    renderPanel("board")
    await screen.findByRole("heading", { name: "#design · 3 conversations" })
    expect(screen.queryByRole("slider")).toBeNull()
  })
})
