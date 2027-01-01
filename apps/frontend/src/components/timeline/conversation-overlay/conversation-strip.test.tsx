import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useLayoutEffect, useMemo, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ConversationMapConversation, ConversationWithStaleness, StreamConversationMap } from "@threahq/types"
import { StreamTypes } from "@threahq/types"
import { act, cleanup, fireEvent, render, screen, userEvent, waitFor, within } from "@/test"
import { ServicesProvider } from "@/contexts"
import { clearStreams, seedStream, seedWorkspaceUser } from "@/test/workspace-rows"
import { ConversationOverlayPanel, type ConversationReveal } from "./conversation-overlay"
import { useConversationOverlay } from "./use-conversation-overlay"
import {
  STRIP_KEY_SETTLE_MS,
  type FeedStripSource,
  type StripItemDetail,
  type TimelineStripSource,
} from "./conversation-strip"
import * as stripModelModule from "./strip-model"
import {
  STRIP_BAND_MIN_PX,
  STRIP_BAR_PITCH,
  STRIP_LABEL_PX,
  STRIP_TICK_PITCH,
  type FeedStripRow,
  type StripItem,
  type StripMark,
} from "./strip-model"
import type { JumpResult } from "./jump"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_design"
const AUTHOR_ID = "user_mira"
const LOADED_DAY = "2026-12-12"
const OLDER_DAY = "2026-11-02"
const NOW = new Date(2026, 11, 28, 12)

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

const OLDER_ITEMS: StripItem[] = [
  { kind: "other", day: OLDER_DAY },
  { kind: "message", messageId: "old_c", day: OLDER_DAY, conversationId: "conv_c", length: 10 },
]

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

const FEED_ROWS: FeedStripRow[] = [
  { kind: "heading", label: "Today", day: LOADED_DAY },
  { kind: "card", conversationId: "conv_b", day: LOADED_DAY },
  { kind: "card", conversationId: "conv_a", day: LOADED_DAY },
  { kind: "heading", label: "Earlier this week", day: "2026-12-09" },
  { kind: "card", conversationId: "conv_c", day: "2026-12-09" },
  { kind: "other" },
]

function deferred() {
  let settle: (result: JumpResult) => void = () => {}
  const promise = new Promise<JumpResult>((resolve) => (settle = resolve))
  return { promise, settle: (result: JumpResult) => act(async () => settle(result)) }
}

function fakeTimeline() {
  const listeners = new Set<() => void>()
  const viewport = { first: 1, top: 1, last: 2 }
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
    navigation: 0,
    loadOlder: (_items?: StripItem[]) => {},
    setMarks: (_marks: Record<string, StripMark>) => {},
    scrollToItem: vi.fn<(index: number) => void>(),
    scrollByScreen: vi.fn<(direction: -1 | 1) => void>(),
    goToDay: vi.fn(async (_day: string): Promise<JumpResult> => "shown"),
    goToEnd: vi.fn<() => void>(),
    jumpToMessage: vi.fn(async (_messageId: string): Promise<JumpResult> => "shown"),
    cancelJump: vi.fn<() => void>(),
    describeItem,
    listeners,
    scrollTo(first: number, last: number, top = first) {
      viewport.first = first
      viewport.top = top
      viewport.last = last
      act(() => {
        for (const listener of listeners) listener()
      })
    },
  }
}

type FakeTimeline = ReturnType<typeof fakeTimeline>

const LOADED_MESSAGES = ITEM_MESSAGE_IDS.flatMap((messageId, index) =>
  messageId ? [{ messageId, createdAt: new Date(2026, 11, 12, 9, index).toISOString() }] : []
)

function Timeline({ timeline, view }: { timeline: FakeTimeline; view: "timeline" | "board" }) {
  const { context, inViewConversations, list } = useConversationOverlay({
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    enabled: true,
    loadedMessages: LOADED_MESSAGES,
  })
  const model = context?.model
  const [older, setOlder] = useState<StripItem[]>([])
  const [marks, setMarks] = useState<Record<string, StripMark>>({})
  useLayoutEffect(() => {
    timeline.loadOlder = (items = OLDER_ITEMS) => act(() => setOlder(items))
    timeline.setMarks = (next) => act(() => setMarks(next))
  }, [timeline])
  const reveal = useMemo<ConversationReveal>(() => {
    const source = {
      readViewport: () => ({ ...timeline.viewport }),
      subscribeViewport: (listener: () => void) => {
        timeline.listeners.add(listener)
        return () => void timeline.listeners.delete(listener)
      },
      scrollToItem: timeline.scrollToItem,
      scrollByScreen: timeline.scrollByScreen,
      goToEnd: timeline.goToEnd,
    }
    if (view === "board") {
      const strip: FeedStripSource = { ...source, rows: FEED_ROWS, describeItem: () => null }
      return { kind: "board", revealCard: async () => "shown" as const, cancelJump: timeline.cancelJump, strip }
    }
    const loaded: StripItem[] = ITEM_MESSAGE_IDS.map((messageId) =>
      messageId === null
        ? { kind: "other", day: LOADED_DAY }
        : {
            kind: "message",
            messageId,
            day: LOADED_DAY,
            conversationId: model?.conversationIdByMessageId.get(messageId) ?? null,
            length: SNIPPETS[messageId].length,
            mark: marks[messageId] ?? null,
          }
    )
    const items = [...older, ...loaded]
    const strip: TimelineStripSource = {
      ...source,
      items,
      goToDay: timeline.goToDay,
      describeItem: timeline.describeItem,
      navigationMark: () => timeline.navigation,
    }
    return { kind: "timeline", jumpToMessage: timeline.jumpToMessage, cancelJump: timeline.cancelJump, strip }
  }, [view, model, timeline, older, marks])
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

function renderPanel(view: "timeline" | "board" = "timeline", map: StreamConversationMap = streamMap) {
  const timeline = fakeTimeline()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ServicesProvider
        services={{
          conversations: {
            listByStream: vi.fn(async () => conversations.map((_, n) => member(n))),
            getStreamMap: vi.fn(async () => map),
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
  await screen.findByRole("heading", { name: "3 conversations in #design" })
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
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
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
    vi.useFakeTimers({ now: NOW })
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
      present: timeline.goToEnd.mock.calls.length,
    }).toEqual({
      screens: [[1]],
      firstStep: "Monday, November 2, 1 conversation",
      secondStep: "Sunday, November 1, 2 conversations",
      beforeSettling: [],
      jumped: [["2026-11-01"]],
      present: 1,
    })
  })

  it("should raise the slider value as the place moves up toward older days", async () => {
    renderPanel()
    const slider = await strip()
    slider.focus()
    vi.useFakeTimers({ now: NOW })
    const valueNow = () => Number(slider.getAttribute("aria-valuenow"))

    fireEvent.keyDown(slider, { key: "ArrowUp" })
    const newer = { now: valueNow(), text: slider.getAttribute("aria-valuetext") }
    fireEvent.keyDown(slider, { key: "ArrowUp" })
    const older = { now: valueNow(), text: slider.getAttribute("aria-valuetext") }

    expect({ rose: older.now > newer.now, newer: newer.text, older: older.text }).toEqual({
      rose: true,
      newer: "Monday, November 2, 1 conversation",
      older: "Sunday, November 1, 2 conversations",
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

  it("should not scroll to a message the drag passed over after it is released on an older day", async () => {
    const timeline = renderPanel()
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: tickY(1), pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: tickY(3), pointerId: 1 })
    fireEvent.pointerMove(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

    expect({ scrolled: timeline.scrollToItem.mock.calls, jumped: timeline.goToDay.mock.calls }).toEqual({
      scrolled: [[1]],
      jumped: [["2026-11-01"]],
    })
  })

  it("should not ask for a day stepped to by key once focus leaves the strip before the keys settle", async () => {
    const timeline = renderPanel()
    const slider = await strip()
    slider.focus()

    fireEvent.keyDown(slider, { key: "ArrowDown" })
    vi.useFakeTimers({ now: NOW })
    fireEvent.keyDown(slider, { key: "ArrowUp" })
    const stepped = slider.getAttribute("aria-valuetext")
    act(() => slider.blur())
    act(() => vi.advanceTimersByTime(STRIP_KEY_SETTLE_MS))

    expect({
      stepped,
      left: slider.getAttribute("aria-valuetext"),
      jumped: timeline.goToDay.mock.calls,
      tip: tip(),
    }).toEqual({
      stepped: "Monday, November 2, 1 conversation",
      left: expect.not.stringContaining("November"),
      jumped: [],
      tip: null,
    })
  })
})

function ticks() {
  return [...screen.getByTestId("conversation-strip").querySelectorAll<HTMLElement>("[data-strip-tick]")].map(
    (tick) => ({
      conversation: tick.dataset.stripTick,
      dimmed: tick.style.opacity !== "",
      mark: tick.querySelector<HTMLElement>("[data-mark]")?.dataset.mark ?? null,
    })
  )
}

function stripLabels() {
  return [...screen.getByTestId("conversation-strip").querySelectorAll<HTMLElement>("[data-strip-label]")].map(
    (label) => label.textContent
  )
}

function stepperOf(name: string) {
  return within(screen.getByRole("group", { name: `Parts of ${name}` }))
}

function position(name: string) {
  return stepperOf(name).getByTestId("part-position").querySelector(".sr-only")?.textContent
}

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))

async function focusCabinWeekend() {
  const user = userEvent.setup()
  await strip()
  await user.click(screen.getByRole("button", { name: /^Cabin weekend/ }))
  await screen.findByRole("group", { name: "Parts of Cabin weekend" })
  return user
}

describe("Following one conversation", () => {
  it("should dim the other conversations on the strip when one is focused, without rebuilding the map", async () => {
    const timeline = renderPanel()
    await strip()
    const builds = vi.spyOn(stripModelModule, "buildStripModel")
    await focusCabinWeekend()
    const shares = [...screen.getByTestId("conversation-strip").querySelectorAll<HTMLElement>("[data-strip-share]")]

    expect({
      ticks: ticks(),
      dimmedShares: shares.filter((share) => share.style.opacity !== "").map((share) => share.dataset.stripShare),
      rebuilt: builds.mock.calls.length,
      moved: [...timeline.scrollToItem.mock.calls, ...timeline.jumpToMessage.mock.calls],
    }).toEqual({
      ticks: [
        { conversation: "conv_a", dimmed: false, mark: null },
        { conversation: "conv_b", dimmed: true, mark: null },
        { conversation: "conv_a", dimmed: false, mark: null },
        { conversation: "", dimmed: true, mark: null },
      ],
      dimmedShares: ["conv_b", "conv_c"],
      rebuilt: 0,
      moved: [],
    })
  })

  it("should name the part on screen and step through the parts in order, older history through the jump", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    const stepper = stepperOf("Cabin weekend")
    const seen = [position("Cabin weekend")]

    await user.click(stepper.getByRole("button", { name: "Next part" }))
    seen.push(position("Cabin weekend"))
    const nextDisabledAtEnd = stepper.getByRole("button", { name: "Next part" }).hasAttribute("disabled")
    await user.click(stepper.getByRole("button", { name: "Previous part" }))
    await user.click(stepper.getByRole("button", { name: "Previous part" }))
    seen.push(position("Cabin weekend"))

    expect({
      seen,
      nextDisabledAtEnd,
      previousDisabledAtStart: stepper.getByRole("button", { name: "Previous part" }).hasAttribute("disabled"),
      scrolled: timeline.scrollToItem.mock.calls,
      jumped: timeline.jumpToMessage.mock.calls,
      announced: stepper.getByRole("status").textContent,
    }).toEqual({
      seen: ["Part 2 of 3", "Part 3 of 3", "Part 1 of 3"],
      nextDisabledAtEnd: true,
      previousDisabledAtStart: true,
      scrolled: [[3], [1]],
      jumped: [["old_a"]],
      announced: "Part 1 of 3",
    })
  })

  it("should follow the timeline's scroll without announcing it", async () => {
    const timeline = renderPanel()
    await focusCabinWeekend()

    timeline.scrollTo(3, 4)

    await waitFor(() => expect(position("Cabin weekend")).toBe("Part 3 of 3"))
    expect(stepperOf("Cabin weekend").getByRole("status").textContent).toBe("")
  })

  it("should keep a stepped-to part current through scrolls the person did not make, then follow the screen once they do", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Next part" }))
    timeline.scrollTo(3, 4)
    await nextFrame()
    timeline.scrollTo(1, 2)
    await nextFrame()
    const afterLayoutShifts = position("Cabin weekend")
    fireEvent.wheel(document.body, { deltaY: -40 })
    timeline.scrollTo(1, 2)
    await nextFrame()

    expect({ afterLayoutShifts, afterScrollingByHand: position("Cabin weekend") }).toEqual({
      afterLayoutShifts: "Part 3 of 3",
      afterScrollingByHand: "Part 2 of 3",
    })
  })

  it("should keep a stepped-to part current through typing, modifier keys and taps that do not scroll the timeline", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    const composer = document.body.appendChild(document.createElement("div"))
    composer.contentEditable = "true"

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Next part" }))
    timeline.scrollTo(1, 2)
    await nextFrame()
    fireEvent.pointerDown(composer)
    fireEvent.keyDown(composer, { key: " " })
    fireEvent.keyDown(document.body, { key: "Shift" })
    fireEvent.pointerDown(document.body)
    await nextFrame()

    expect(position("Cabin weekend")).toBe("Part 3 of 3")
    composer.remove()
  })

  it("should end a pending step without a failure when the timeline gives it up to the person, and follow the screen", async () => {
    const timeline = renderPanel()
    const load = deferred()
    timeline.jumpToMessage.mockReturnValueOnce(load.promise)
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    const pending = screen.getByRole("group", { name: "Parts of Cabin weekend" }).getAttribute("aria-busy")
    fireEvent.wheel(document.body, { deltaY: 40 })
    timeline.scrollTo(3, 4)
    await load.settle("superseded")
    await nextFrame()

    expect({
      pending,
      busy: screen.getByRole("group", { name: "Parts of Cabin weekend" }).getAttribute("aria-busy"),
      at: position("Cabin weekend"),
      failure: stepperOf("Cabin weekend").queryByText(/Couldn't load/),
      cancelled: timeline.cancelJump.mock.calls.length,
    }).toEqual({ pending: "true", busy: "false", at: "Part 3 of 3", failure: null, cancelled: 0 })
  })

  it("should follow the screen when another navigation gives up a pending step after the timeline already moved", async () => {
    const timeline = renderPanel()
    const load = deferred()
    timeline.jumpToMessage.mockReturnValueOnce(load.promise)
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    timeline.navigation++
    timeline.scrollTo(3, 4)
    await nextFrame()
    await load.settle("superseded")

    expect(position("Cabin weekend")).toBe("Part 3 of 3")
  })

  it("should follow the screen once a day the strip loads moves the timeline after a step landed, however long it took", async () => {
    const timeline = renderPanel()
    const load = deferred()
    timeline.goToDay.mockReturnValueOnce(load.promise)
    const user = await focusCabinWeekend()
    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Next part" }))
    const landed = position("Cabin weekend")

    const slider = await strip()
    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 650)))
    await load.settle("shown")
    timeline.scrollTo(1, 2)
    await nextFrame()

    expect({ landed, after: position("Cabin weekend") }).toEqual({ landed: "Part 3 of 3", after: "Part 2 of 3" })
  })

  it("should follow the screen once a jump the stepper did not start moves the timeline after a step landed", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Next part" }))
    timeline.scrollTo(1, 2)
    await nextFrame()
    const throughLayoutShifts = position("Cabin weekend")

    timeline.navigation++
    timeline.scrollTo(1, 2)
    await nextFrame()

    expect({ throughLayoutShifts, after: position("Cabin weekend") }).toEqual({
      throughLayoutShifts: "Part 3 of 3",
      after: "Part 2 of 3",
    })
  })

  it("should keep naming the part on screen when older history loads before the timeline's reading catches up", async () => {
    const timeline = renderPanel()
    await focusCabinWeekend()
    timeline.scrollTo(3, 4)
    await waitFor(() => expect(position("Cabin weekend")).toBe("Part 3 of 3"))

    timeline.loadOlder()
    const beforeTheReadingCatchesUp = position("Cabin weekend")
    timeline.scrollTo(5, 6)
    await nextFrame()

    expect({ beforeTheReadingCatchesUp, after: position("Cabin weekend") }).toEqual({
      beforeTheReadingCatchesUp: "Part 3 of 3",
      after: "Part 3 of 3",
    })
  })

  it("should keep the stepped-to part when older history joins its run", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    timeline.scrollTo(3, 4)
    await waitFor(() => expect(position("Cabin weekend")).toBe("Part 3 of 3"))

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    timeline.loadOlder([
      { kind: "message", messageId: "eve_a", day: "2026-12-11", conversationId: "conv_a", length: 9 },
    ])
    timeline.scrollTo(4, 5)
    await nextFrame()

    expect({ at: position("Cabin weekend"), scrolled: timeline.scrollToItem.mock.calls }).toEqual({
      at: "Part 2 of 3",
      scrolled: [[1]],
    })
  })

  it("should go back to the part last landed or read from the screen when a step fails after replacing an earlier one", async () => {
    const timeline = renderPanel("timeline", {
      ...streamMap,
      days: [{ day: "2026-10-01", conversationId: "conv_a", count: 1, firstMessageId: "older_a" }, ...streamMap.days],
    })
    const replaced = deferred()
    const failing = deferred()
    timeline.jumpToMessage.mockReturnValueOnce(replaced.promise).mockReturnValueOnce(failing.promise)
    const user = await focusCabinWeekend()
    const before = position("Cabin weekend")

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    await replaced.settle("superseded")
    await failing.settle("unreachable")

    expect({
      before,
      at: position("Cabin weekend"),
      said: stepperOf("Cabin weekend").getByRole("status").textContent,
      jumped: timeline.jumpToMessage.mock.calls,
    }).toEqual({
      before: "Part 3 of 4",
      at: "Part 3 of 4",
      said: "Couldn't load that part",
      jumped: [["old_a"], ["older_a"]],
    })
  })

  it("should show progress on the stepper while an older part loads, and say in place when it cannot", async () => {
    const timeline = renderPanel()
    const load = deferred()
    timeline.jumpToMessage.mockReturnValueOnce(load.promise)
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    const pending = {
      busy: screen.getByRole("group", { name: "Parts of Cabin weekend" }).getAttribute("aria-busy"),
      at: position("Cabin weekend"),
    }
    await load.settle("unreachable")

    expect({
      pending,
      busy: screen.getByRole("group", { name: "Parts of Cabin weekend" }).getAttribute("aria-busy"),
      at: position("Cabin weekend"),
      said: stepperOf("Cabin weekend").getByRole("status").textContent,
    }).toEqual({
      pending: { busy: "true", at: "Part 1 of 3" },
      busy: "false",
      at: "Part 2 of 3",
      said: "Couldn't load that part",
    })
  })

  it("should go back to the start of the part the person is in before stepping to the part above it", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    timeline.scrollTo(2, 2)
    await nextFrame()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))

    expect({
      at: position("Cabin weekend"),
      scrolled: timeline.scrollToItem.mock.calls,
      jumped: timeline.jumpToMessage.mock.calls,
    }).toEqual({ at: "Part 2 of 3", scrolled: [[1]], jumped: [] })
  })

  it("should retry the same part when the same direction is pressed after a step could not load", async () => {
    const timeline = renderPanel()
    timeline.jumpToMessage.mockImplementationOnce(async () => {
      timeline.scrollTo(0, 0)
      return "unreachable"
    })
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    await waitFor(() =>
      expect(stepperOf("Cabin weekend").getByRole("status").textContent).toBe("Couldn't load that part")
    )
    const afterFailure = position("Cabin weekend")
    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))

    expect({ afterFailure, jumped: timeline.jumpToMessage.mock.calls }).toEqual({
      afterFailure: "Part 2 of 3",
      jumped: [["old_a"], ["old_a"]],
    })
  })

  it("should step from the folded panel and let go of the focus there", async () => {
    const timeline = renderPanel()
    const user = await focusCabinWeekend()
    await user.click(screen.getByRole("button", { name: "Collapse conversations panel" }))

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Next part" }))
    const stepped = { at: position("Cabin weekend"), scrolled: timeline.scrollToItem.mock.calls }
    await user.click(screen.getByRole("button", { name: "Clear focus on Cabin weekend" }))

    expect({
      stepped,
      pill: screen.getByRole("button", { name: "Show conversations in view" }).textContent,
      stepper: screen.queryByRole("group", { name: "Parts of Cabin weekend" }),
    }).toEqual({ stepped: { at: "Part 3 of 3", scrolled: [[3]] }, pill: "", stepper: null })
  })

  it("should offer no stepper in Board view, where a card holds the whole conversation", async () => {
    renderPanel("board")
    const user = userEvent.setup()
    await screen.findByRole("heading", { name: "3 conversations in #design" })
    await user.click(screen.getByRole("button", { name: /^Cabin weekend/ }))
    expect(screen.queryByRole("group", { name: "Parts of Cabin weekend" })).toBeNull()
  })
})

describe("New and mention marks", () => {
  it("should mark new and mentioning messages, label where unread begins, count new on rows, and clear when read", async () => {
    const timeline = renderPanel()
    await strip()
    timeline.setMarks({ m2: "new", m3: "mention" })
    const cabin = () => screen.getByRole("button", { name: /^Cabin weekend/ })
    const concert = () => screen.getByRole("button", { name: /^Concert tickets/ })
    const marked = {
      ticks: ticks().map((tick) => tick.mark),
      labels: stripLabels(),
      cabin: { name: cabin().textContent, mention: within(cabin()).queryByText("Mentions you") !== null },
      concert: concert().textContent,
    }

    timeline.setMarks({})

    expect({
      marked,
      read: {
        ticks: ticks().map((tick) => tick.mark),
        labels: stripLabels(),
        cabin: cabin().textContent,
        concert: concert().textContent,
      },
    }).toEqual({
      marked: {
        ticks: [null, "new", "mention", null],
        labels: ["Nov", "Dec 12", "New"],
        cabin: { name: "Cabin weekend1 new messageMentions you@1 new", mention: true },
        concert: "Concert tickets1 new message1 new",
      },
      read: {
        ticks: [null, null, null, null],
        labels: ["Nov", "Dec 12"],
        cabin: "Cabin weekend2",
        concert: "Concert tickets1",
      },
    })
  })
  it("should drop the preview when marks clear under a pointer resting on the last tick", async () => {
    const timeline = renderPanel()
    const slider = await strip()
    timeline.setMarks({ m2: "new" })
    fireEvent.pointerMove(slider, { clientY: 10_000, pointerId: 1, pointerType: "mouse" })
    expect(tip()).not.toBeNull()

    timeline.setMarks({})

    expect({ tip: tip(), labels: stripLabels() }).toEqual({ tip: null, labels: ["Nov", "Dec 12"] })
  })
})

describe("Jumps the strip starts", () => {
  it("should show progress at an older day while it loads and say in place when it cannot", async () => {
    const timeline = renderPanel()
    const load = deferred()
    timeline.goToDay.mockReturnValueOnce(load.promise)
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    const pending = {
      busy: slider.getAttribute("aria-busy"),
      ring: screen.queryByTestId("conversation-strip-pending") !== null,
    }
    await load.settle("unreachable")

    expect({ pending, busy: slider.getAttribute("aria-busy"), said: screen.getByRole("alert").textContent }).toEqual({
      pending: { busy: "true", ring: true },
      busy: "false",
      said: "Couldn't load Sunday, November 1",
    })
  })

  it("should keep saying a day could not load while the pointer still rests on the strip", async () => {
    const timeline = renderPanel()
    timeline.goToDay.mockResolvedValueOnce("unreachable")
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "mouse" })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "mouse" })

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't load Sunday, November 1"))
    expect(tip()?.textContent).toMatch(/^Couldn't load Sunday, November 1Sunday, November 1/)
  })
})

describe("Cancelling a jump", () => {
  it("should cancel a pending day jump when another day replaces it, and not when the replaced one settles", async () => {
    const timeline = renderPanel()
    const first = deferred()
    timeline.goToDay.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise<JumpResult>(() => {}))
    const slider = await strip()

    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 1, pointerType: "touch" })
    const beforeReplace = timeline.cancelJump.mock.calls.length
    fireEvent.pointerDown(slider, { clientY: BAR_1_NOV_Y, pointerId: 2, pointerType: "touch" })
    fireEvent.pointerUp(slider, { clientY: BAR_1_NOV_Y, pointerId: 2, pointerType: "touch" })
    const afterReplace = timeline.cancelJump.mock.calls.length
    await first.settle("superseded")

    expect({
      beforeReplace,
      afterReplace,
      afterSettle: timeline.cancelJump.mock.calls.length,
      busy: slider.getAttribute("aria-busy"),
    }).toEqual({ beforeReplace: 0, afterReplace: 1, afterSettle: 1, busy: "true" })
  })

  it("should cancel a pending part step when the focus is let go", async () => {
    const timeline = renderPanel()
    timeline.jumpToMessage.mockReturnValueOnce(new Promise<JumpResult>(() => {}))
    const user = await focusCabinWeekend()

    await user.click(stepperOf("Cabin weekend").getByRole("button", { name: "Previous part" }))
    const pending = timeline.cancelJump.mock.calls.length
    await user.click(screen.getByRole("button", { name: /^Cabin weekend/ }))

    expect({ pending, cancelled: timeline.cancelJump.mock.calls.length }).toEqual({ pending: 0, cancelled: 1 })
  })
})

describe("ConversationStrip in Board view", () => {
  it("should mirror the loaded cards in feed order under the feed's headings", async () => {
    renderPanel("board")
    await strip()
    expect({ ticks: ticks().map((tick) => tick.conversation), labels: stripLabels() }).toEqual({
      ticks: ["conv_b", "conv_a", "conv_c"],
      labels: ["Today", "Earlier this week"],
    })
  })

  it("should place the band over the cards on screen and scroll the feed to a clicked card", async () => {
    const timeline = renderPanel("board")
    const slider = await strip()
    const cardY = (n: number) => STRIP_LABEL_PX + n * STRIP_TICK_PITCH + 1
    const before = band()

    timeline.scrollTo(4, 5)
    await waitFor(() => expect(band().transform).not.toBe(before.transform))
    fireEvent.pointerDown(slider, { clientY: cardY(1), pointerId: 1 })
    fireEvent.pointerUp(slider, { clientY: cardY(1), pointerId: 1 })

    expect({ before, after: band(), scrolled: timeline.scrollToItem.mock.calls }).toEqual({
      before: {
        transform: `translateY(${STRIP_LABEL_PX}px)`,
        height: `${Math.max(STRIP_BAND_MIN_PX, 2 * STRIP_TICK_PITCH)}px`,
        visibility: "visible",
      },
      after: {
        transform: `translateY(${2 * STRIP_LABEL_PX + 2 * STRIP_TICK_PITCH}px)`,
        height: `${Math.max(STRIP_BAND_MIN_PX, STRIP_TICK_PITCH)}px`,
        visibility: "visible",
      },
      scrolled: [[2]],
    })
  })
})
