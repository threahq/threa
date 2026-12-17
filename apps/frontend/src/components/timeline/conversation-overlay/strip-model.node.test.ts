import { describe, expect, it } from "vitest"
import type { ConversationMapDay } from "@threahq/types"
import {
  bandBox,
  buildStripModel,
  itemShift,
  layoutStrip,
  segmentAt,
  stepByDay,
  STRIP_BAND_MIN_PX,
  STRIP_BAR_PITCH,
  STRIP_LABEL_PX,
  STRIP_TICK_PITCH,
  type StripItem,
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
      case "month":
        return `m ${segment.month} → ${segment.target.day}`
      case "tick":
        return `t ${segment.messageId} ${segment.conversationId ?? "-"} → item ${segment.target.index}`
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
