import { describe, expect, it } from "vitest"
import type { Activity, ConversationMapDay, StreamEvent } from "@threahq/types"
import type { TimelineItem } from "../event-list"
import {
  bandBox,
  buildFeedStripModel,
  buildStripModel,
  marksByConversation,
  mentionMessageKey,
  strongestMark,
  stripItemsFromTimeline,
  itemShift,
  layoutStrip,
  segmentAt,
  stepByDay,
  STRIP_BAND_MIN_PX,
  STRIP_BAR_PITCH,
  STRIP_LABEL_PX,
  STRIP_TICK_PITCH,
  type FeedStripRow,
  type StripItem,
  type StripMark,
  type StripModel,
} from "./strip-model"

const listed = new Set(["conv_a", "conv_b", "conv_c"])

const message = (messageId: string, day: string, conversationId: string | null = "conv_a", length = 0): StripItem => ({
  kind: "message",
  messageId,
  day,
  conversationId,
  length,
})
const other = (day: string | null): StripItem => ({ kind: "other", day })
const mapDay = (day: string, conversationId: string, count: number): ConversationMapDay => ({
  day,
  conversationId,
  count,
  firstMessageId: `first_${day}_${conversationId}`,
})

function shape(model: StripModel): string[] {
  return model.segments.map((segment) => {
    switch (segment.kind) {
      case "day":
        return `d ${segment.day} → item ${segment.target.index}`
      case "unread":
        return `u ${segment.day} → item ${segment.target.index}`
      case "heading":
        return `h ${segment.label} → item ${segment.target.index}`
      case "month":
        return `m ${segment.month} → ${segment.target.day}`
      case "tick":
        return `t ${segment.anchorId} ${segment.conversationId ?? "-"}${segment.mark ? ` ${segment.mark}` : ""} → item ${segment.target.index}`
      case "bar":
        return `b ${segment.day} ${segment.shares.map((share) => `${share.conversationId}:${share.count}`).join(",")} → ${segment.target.day}`
    }
  })
}

describe("buildStripModel", () => {
  it.each([
    {
      name: "an empty stream",
      items: [],
      days: [],
      segments: [],
      loaded: [0, 0],
      segmentOfItem: [],
    },
    {
      name: "a single loaded day with a day divider and a system event",
      items: [
        other("2026-12-12"),
        message("m1", "2026-12-12"),
        other("2026-12-12"),
        message("m2", "2026-12-12", "conv_b"),
      ],
      days: [mapDay("2026-12-12", "conv_a", 1), mapDay("2026-12-12", "conv_b", 1)],
      segments: ["d 2026-12-12 → item 0", "t m1 conv_a → item 1", "t m2 conv_b → item 3"],
      loaded: [0, 3],
      segmentOfItem: [0, 1, 2, 2],
    },
    {
      name: "older and newer days around a loaded window, with month markers and shares",
      items: [message("m1", "2026-11-03"), message("m2", "2026-11-04", "conv_b")],
      days: [
        mapDay("2026-10-30", "conv_a", 4),
        mapDay("2026-10-30", "conv_c", 2),
        mapDay("2026-11-01", "conv_c", 1),
        mapDay("2026-11-03", "conv_a", 5),
        mapDay("2026-11-04", "conv_b", 1),
        mapDay("2026-11-20", "conv_b", 3),
        mapDay("2026-12-01", "conv_a", 2),
      ],
      segments: [
        "m 2026-10 → 2026-10-30",
        "b 2026-10-30 conv_a:4,conv_c:2 → 2026-10-30",
        "m 2026-11 → 2026-11-01",
        "b 2026-11-01 conv_c:1 → 2026-11-01",
        "d 2026-11-03 → item 0",
        "t m1 conv_a → item 0",
        "d 2026-11-04 → item 1",
        "t m2 conv_b → item 1",
        "b 2026-11-20 conv_b:3 → 2026-11-20",
        "m 2026-12 → 2026-12-01",
        "b 2026-12-01 conv_a:2 → 2026-12-01",
      ],
      loaded: [4, 8],
      segmentOfItem: [5, 7],
    },
    {
      name: "a partly loaded edge day, drawn only from what is loaded",
      items: [message("m9", "2026-11-03"), message("m10", "2026-11-03")],
      days: [mapDay("2026-11-02", "conv_a", 3), mapDay("2026-11-03", "conv_a", 10)],
      segments: [
        "m 2026-11 → 2026-11-02",
        "b 2026-11-02 conv_a:3 → 2026-11-02",
        "d 2026-11-03 → item 0",
        "t m9 conv_a → item 0",
        "t m10 conv_a → item 1",
      ],
      loaded: [2, 5],
      segmentOfItem: [3, 4],
    },
    {
      name: "messages without a listed conversation as neutral ticks",
      items: [message("m1", "2026-12-12", null), message("m2", "2026-12-12", "conv_in_thread")],
      days: [],
      segments: ["d 2026-12-12 → item 0", "t m1 - → item 0", "t m2 - → item 1"],
      loaded: [0, 3],
      segmentOfItem: [1, 2],
    },
    {
      name: "only older days while the map has answered and nothing is loaded",
      items: [other(null)],
      days: [mapDay("2026-12-01", "conv_a", 2)],
      segments: ["m 2026-12 → 2026-12-01", "b 2026-12-01 conv_a:2 → 2026-12-01"],
      loaded: [2, 2],
      segmentOfItem: [-1],
    },
    {
      name: "leading skeleton rows and a trailing agent card following the nearest message",
      items: [other(null), other(null), message("m1", "2026-12-12"), other("2026-12-12")],
      days: [],
      segments: ["d 2026-12-12 → item 2", "t m1 conv_a → item 2"],
      loaded: [0, 2],
      segmentOfItem: [1, 1, 1, 1],
    },
  ])("should build $name", ({ items, days, segments, loaded, segmentOfItem }) => {
    const model = buildStripModel({ items, days, listed })
    expect({
      segments: shape(model),
      loaded: [model.loadedFrom, model.loadedTo],
      segmentOfItem: [...model.segmentOfItem],
    }).toEqual({ segments, loaded, segmentOfItem })
  })

  it("should hint at message length in a tick's weight, capped", () => {
    const model = buildStripModel({
      items: [message("short", "2026-12-12", "conv_a", 0), message("long", "2026-12-12", "conv_a", 5000)],
      days: [],
      listed,
    })
    expect(model.segments.flatMap((segment) => (segment.kind === "tick" ? [segment.weight] : []))).toEqual([0.3, 1])
  })
})

function bigStream(messages: number, olderDays: number): StripModel {
  const items: StripItem[] = Array.from({ length: messages }, (_, i) =>
    message(`m${i}`, `2026-12-${String(10 + Math.floor(i / 1000)).padStart(2, "0")}`, `conv_${"abc"[i % 3]}`)
  )
  const days = Array.from({ length: olderDays }, (_, i) => {
    const date = new Date(Date.UTC(2025, 0, 1 + i))
    return mapDay(date.toISOString().slice(0, 10), "conv_a", 3)
  })
  return buildStripModel({ items, days, listed })
}

describe("itemShift", () => {
  const before = buildStripModel({
    items: [other("2026-12-12"), message("m1", "2026-12-12"), message("m2", "2026-12-12")],
    days: [],
    listed,
  })
  it.each([
    {
      name: "older rows prepended",
      items: [other("2026-12-11"), message("m0", "2026-12-11"), other("2026-12-12"), message("m1", "2026-12-12")],
      shift: 2,
    },
    {
      name: "newer rows appended",
      items: [other("2026-12-12"), message("m1", "2026-12-12"), message("m3", "2026-12-12")],
      shift: 0,
    },
    { name: "no message in common", items: [message("m9", "2026-12-13")], shift: 0 },
  ])("should follow the first loaded message when $name", ({ items, shift }) => {
    expect(itemShift(before, buildStripModel({ items, days: [], listed }))).toBe(shift)
  })
})

describe("layoutStrip", () => {
  it("should keep natural sizes when everything fits", () => {
    const model = buildStripModel({
      items: [message("m1", "2026-11-03"), message("m2", "2026-11-03")],
      days: [mapDay("2026-11-01", "conv_a", 2)],
      listed,
    })
    const layout = layoutStrip(model, 300)
    expect({ tops: [...layout.tops], rows: layout.rows.map((row) => row.kind) }).toEqual({
      tops: [
        0,
        STRIP_LABEL_PX,
        STRIP_LABEL_PX + STRIP_BAR_PITCH,
        2 * STRIP_LABEL_PX + STRIP_BAR_PITCH,
        2 * STRIP_LABEL_PX + STRIP_BAR_PITCH + STRIP_TICK_PITCH,
      ],
      rows: ["label", "bars", "label", "ticks", "ticks"],
    })
  })

  it("should fit 3,000 loaded messages and 400 older days in the height, with rows bounded by the height", () => {
    const model = bigStream(3000, 400)
    const layout = layoutStrip(model, 320)
    const last = model.segments.length - 1
    const room = (kind: string) =>
      model.segments.reduce((sum, segment, i) => sum + (segment.kind === kind ? layout.heights[i] : 0), 0)
    expect({
      fits: layout.tops[last] + layout.heights[last] <= 320 + 1e-6,
      windowKeepsItsShare: room("tick") / (room("tick") + room("bar")) >= 0.55 - 1e-9,
      rowsBounded: layout.rows.length <= 320 / STRIP_TICK_PITCH + 40,
    }).toEqual({ fits: true, windowKeepsItsShare: true, rowsBounded: true })
  })

  it("should find the segment under a point, preferring content over an unlabelled marker at the same height", () => {
    const model = bigStream(3000, 400)
    const layout = layoutStrip(model, 320)
    const atBottom = segmentAt(layout, 319.9)
    expect({ top: model.segments[segmentAt(layout, 0)].kind, bottom: model.segments[atBottom].kind }).toEqual({
      top: "month",
      bottom: "tick",
    })
  })
})

describe("bandBox", () => {
  it("should cover the segments of the first and last item on screen", () => {
    const model = buildStripModel({
      items: [
        message("m1", "2026-12-12"),
        message("m2", "2026-12-12"),
        message("m3", "2026-12-12"),
        message("m4", "2026-12-12"),
      ],
      days: [],
      listed,
    })
    const layout = layoutStrip(model, 200)
    expect(bandBox(model, layout, { first: 1, last: 3 })).toEqual({
      top: STRIP_LABEL_PX + STRIP_TICK_PITCH,
      height: 3 * STRIP_TICK_PITCH,
    })
  })

  it("should keep a minimum height and stay inside the strip", () => {
    const model = buildStripModel({
      items: [message("m1", "2026-12-12"), message("m2", "2026-12-12")],
      days: [],
      listed,
    })
    const layout = layoutStrip(model, 20)
    expect(bandBox(model, layout, { first: 1, last: 1 })).toEqual({ top: 14, height: 6 })
  })

  it("should touch both ends of the loaded window when the oldest and newest loaded rows are on screen", () => {
    const model = buildStripModel({
      items: [message("m1", "2026-12-11"), other("2026-12-12"), message("m2", "2026-12-12"), other("2026-12-12")],
      days: [mapDay("2026-12-01", "conv_a", 1)],
      listed,
    })
    const layout = layoutStrip(model, 200)
    const windowTop = layout.tops[model.loadedFrom]
    const windowBottom = layout.tops[model.loadedTo - 1] + layout.heights[model.loadedTo - 1]
    expect({
      oldest: bandBox(model, layout, { first: 0, last: 0 })?.top,
      newest: bandBox(model, layout, { first: 3, last: 3 }),
      whole: bandBox(model, layout, { first: 0, last: 3 }),
    }).toEqual({
      oldest: windowTop,
      newest: { top: windowBottom - STRIP_TICK_PITCH, height: STRIP_BAND_MIN_PX },
      whole: { top: windowTop, height: windowBottom - windowTop },
    })
  })

  it("should have no band when nothing is loaded", () => {
    const model = buildStripModel({ items: [], days: [mapDay("2026-12-01", "conv_a", 1)], listed })
    expect(bandBox(model, layoutStrip(model, 100), { first: 0, last: 0 })).toBeNull()
  })
})

describe("stepByDay", () => {
  const model = buildStripModel({
    items: [message("m1", "2026-11-03"), message("m2", "2026-11-03"), message("m3", "2026-11-04")],
    days: [mapDay("2026-10-30", "conv_a", 1), mapDay("2026-11-01", "conv_a", 1)],
    listed,
  })
  it.each([
    { from: 6, direction: -1 as const, to: 3, name: "from a tick back to the bar before its day" },
    { from: 8, direction: -1 as const, to: 4, name: "from a tick back to the previous loaded day" },
    { from: 5, direction: 1 as const, to: 7, name: "from a tick forward to the next loaded day" },
    { from: 3, direction: -1 as const, to: 1, name: "from a bar back over a month marker" },
    { from: 1, direction: -1 as const, to: 1, name: "staying at the oldest day" },
    { from: 8, direction: 1 as const, to: 8, name: "staying at the newest day" },
  ])("should step $name", ({ from, direction, to }) => {
    expect(stepByDay(model.segments, from, direction)).toBe(to)
  })
})

const marked = (messageId: string, mark: StripMark, conversationId: string | null = "conv_a"): StripItem => ({
  kind: "message",
  messageId,
  day: "2026-12-12",
  conversationId,
  length: 0,
  mark,
})

describe("marks", () => {
  it("should label where unread begins once, before the first marked message, and carry each message's mark", () => {
    const model = buildStripModel({
      items: [marked("m1", null), marked("m2", "new", "conv_b"), marked("m3", "mention"), marked("m4", "new")],
      days: [],
      listed,
    })
    expect(shape(model)).toEqual([
      "d 2026-12-12 → item 0",
      "t m1 conv_a → item 0",
      "u 2026-12-12 → item 1",
      "t m2 conv_b new → item 1",
      "t m3 conv_a mention → item 2",
      "t m4 conv_a new → item 3",
    ])
  })

  it.each([
    { name: "no mark", marks: [null, null] as StripMark[], strongest: null },
    { name: "new", marks: [null, "new"] as StripMark[], strongest: "new" },
    { name: "a mention over new", marks: ["new", "mention"] as StripMark[], strongest: "mention" },
  ])("should draw a row of ticks with $name", ({ marks, strongest }) => {
    const model = buildStripModel({
      items: marks.map((mark, i) => marked(`m${i}`, mark)),
      days: [],
      listed,
    })
    expect(strongestMark(model.segments, 0, model.segments.length)).toBe(strongest)
  })

  it("should count new messages and mentions per conversation, leaving out unlisted messages", () => {
    const counts = marksByConversation([
      marked("m1", "new"),
      marked("m2", "mention"),
      marked("m3", null),
      marked("m4", "new", "conv_b"),
      marked("m5", "mention", null),
      other("2026-12-12"),
    ])
    expect(Object.fromEntries(counts)).toEqual({
      conv_a: { newCount: 2, mentions: 1 },
      conv_b: { newCount: 1, mentions: 0 },
    })
  })
})

describe("stripItemsFromTimeline", () => {
  const event = (messageId: string, sequence: string, actorId: string): TimelineItem => {
    const streamEvent: StreamEvent = {
      id: `evt_${messageId}`,
      streamId: "stream_1",
      sequence,
      eventType: "message_created",
      payload: { messageId, contentMarkdown: "hi" },
      actorId,
      actorType: "user",
      createdAt: new Date(2026, 11, 12, 10).toISOString(),
    }
    return { type: "event", event: streamEvent, conversationRow: { conversationId: "conv_a", blockStart: false } }
  }
  const items = [event("m1", "10", "user_other"), event("m2", "11", "user_other"), event("m3", "12", "user_me")]
  const marksOf = (strip: StripItem[]) => strip.map((item) => (item.kind === "message" ? item.mark : undefined))

  it.each([
    {
      name: "past the read frontier, but never the viewer's own",
      sources: { frontier: { sequence: "10", overlay: new Set<string>() }, mentions: [] },
      marks: [null, "new", null],
    },
    {
      name: "read in this session through the overlay",
      sources: { frontier: { sequence: "10", overlay: new Set(["m2"]) }, mentions: [] },
      marks: [null, null, null],
    },
    {
      name: "as mentions when new and mentioning the viewer",
      sources: { frontier: { sequence: "9", overlay: new Set<string>() }, mentions: ["m2"] },
      marks: ["new", "mention", null],
    },
    {
      name: "without a mention once the mentioning message is read",
      sources: { frontier: { sequence: "11", overlay: new Set<string>() }, mentions: ["m1"] },
      marks: [null, null, null],
    },
    {
      name: "nothing, not even mentions, while the read frontier is unknown",
      sources: { frontier: { sequence: null, overlay: new Set<string>() }, mentions: ["m1"] },
      marks: [null, null, null],
    },
  ])("should mark messages $name", ({ sources, marks }) => {
    const strip = stripItemsFromTimeline(items, {
      frontier: sources.frontier,
      viewerId: "user_me",
      mentionMessageIds: new Set(sources.mentions),
    })
    expect(marksOf(strip)).toEqual(marks)
  })

  it("should mark nothing without mark sources", () => {
    expect(marksOf(stripItemsFromTimeline(items))).toEqual([null, null, null])
  })
})

describe("mentionMessageKey", () => {
  const activity = (overrides: Partial<Activity>): Activity => ({
    id: "act",
    workspaceId: "ws_1",
    userId: "user_me",
    activityType: "mention",
    streamId: "stream_1",
    messageId: "m1",
    actorId: "user_other",
    actorType: "user",
    context: {},
    readAt: null,
    createdAt: "2026-12-12T10:00:00.000Z",
    isSelf: false,
    emoji: null,
    ...overrides,
  })

  it("should key the stream's unread mentions by message, stably and without other streams or activity", () => {
    expect(
      mentionMessageKey(
        {
          unreadActivities: [
            activity({ messageId: "m9" }),
            activity({ messageId: "m1" }),
            activity({ id: "dup", messageId: "m9" }),
            activity({ messageId: "m5", streamId: "stream_2" }),
            activity({ messageId: "m6", activityType: "reaction" }),
            activity({ messageId: null }),
          ],
        },
        "stream_1"
      )
    ).toBe("m1,m9")
  })

  it("should be empty before unread state has loaded", () => {
    expect(mentionMessageKey({}, "stream_1")).toBe("")
  })
})

describe("buildFeedStripModel", () => {
  it("should mirror the feed's cards in order under its headings, with other rows following the row above", () => {
    const rows: FeedStripRow[] = [
      { kind: "other" },
      { kind: "heading", label: "Today", day: "2026-12-12" },
      { kind: "card", conversationId: "conv_b", day: "2026-12-12" },
      { kind: "card", conversationId: "conv_a", day: "2026-12-12" },
      { kind: "heading", label: "Earlier this week", day: "2026-12-09" },
      { kind: "card", conversationId: "conv_c", day: "2026-12-09" },
      { kind: "other" },
    ]
    const model = buildFeedStripModel(rows)
    expect({
      segments: shape(model),
      loaded: [model.loadedFrom, model.loadedTo],
      segmentOfItem: [...model.segmentOfItem],
    }).toEqual({
      segments: [
        "h Today → item 1",
        "t conv_b conv_b → item 2",
        "t conv_a conv_a → item 3",
        "h Earlier this week → item 4",
        "t conv_c conv_c → item 5",
      ],
      loaded: [0, 5],
      segmentOfItem: [0, 0, 1, 2, 3, 4, 4],
    })
  })

  it("should step by heading in a feed", () => {
    const model = buildFeedStripModel([
      { kind: "heading", label: "Today", day: "2026-12-12" },
      { kind: "card", conversationId: "conv_a", day: "2026-12-12" },
      { kind: "heading", label: "Earlier", day: "2026-12-09" },
      { kind: "card", conversationId: "conv_b", day: "2026-12-09" },
    ])
    expect([stepByDay(model.segments, 3, -1), stepByDay(model.segments, 1, 1)]).toEqual([0, 2])
  })
})
