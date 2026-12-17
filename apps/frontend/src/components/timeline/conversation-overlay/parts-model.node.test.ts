import { describe, expect, it } from "vitest"
import type { ConversationMapDay } from "@threahq/types"
import { anchorOf, conversationParts, rememberedSteps, screenSteps, type ConversationPart } from "./parts-model"
import type { StripItem } from "./strip-model"

const message = (messageId: string, day: string, conversationId: string | null = "conv_a"): StripItem => ({
  kind: "message",
  messageId,
  day,
  conversationId,
  length: 0,
})
const other = (day: string | null): StripItem => ({ kind: "other", day })
const mapDay = (
  day: string,
  conversationId: string,
  firstMessageId = `first_${day}_${conversationId}`
): ConversationMapDay => ({
  day,
  conversationId,
  count: 2,
  firstMessageId,
})

function shape(parts: ConversationPart[]): string[] {
  return parts.map((part) =>
    part.kind === "loaded" ? `${part.key} ${part.firstIndex}-${part.lastIndex}` : `${part.side} ${part.key}`
  )
}

describe("conversationParts", () => {
  it.each([
    {
      name: "one run when the conversation is the only one loaded",
      items: [message("m1", "2026-12-12"), other("2026-12-12"), message("m2", "2026-12-12")],
      days: [],
      parts: ["m1 0-2"],
    },
    {
      name: "a part per run when conversations alternate",
      items: [
        message("m1", "2026-12-12"),
        message("m2", "2026-12-12", "conv_b"),
        message("m3", "2026-12-12"),
        message("m4", "2026-12-12", "conv_b"),
        message("m5", "2026-12-12"),
      ],
      days: [],
      parts: ["m1 0-0", "m3 2-2", "m5 4-4"],
    },
    {
      name: "one run across messages outside any conversation and other rows",
      items: [
        message("m1", "2026-12-12"),
        message("m2", "2026-12-12", null),
        other("2026-12-12"),
        message("m3", "2026-12-12"),
      ],
      days: [],
      parts: ["m1 0-3"],
    },
    {
      name: "one run when the conversation simply continues past midnight",
      items: [message("m1", "2026-12-11"), other("2026-12-12"), message("m2", "2026-12-12")],
      days: [],
      parts: ["m1 0-2"],
    },
    {
      name: "a new part after midnight when another conversation spoke in between",
      items: [message("m1", "2026-12-11"), message("m2", "2026-12-12", "conv_b"), message("m3", "2026-12-12")],
      days: [],
      parts: ["m1 0-0", "m3 2-2"],
    },
    {
      name: "older and newer days from the map around a loaded window in the middle of history",
      items: [message("m1", "2026-12-10", "conv_b"), message("m2", "2026-12-11")],
      days: [
        mapDay("2026-12-01", "conv_a"),
        mapDay("2026-12-03", "conv_b"),
        mapDay("2026-12-05", "conv_a"),
        mapDay("2026-12-10", "conv_b", "m1"),
        mapDay("2026-12-11", "conv_a", "m2"),
        mapDay("2026-12-14", "conv_a"),
      ],
      parts: [
        "older first_2026-12-01_conv_a",
        "older first_2026-12-05_conv_a",
        "m2 1-1",
        "newer first_2026-12-14_conv_a",
      ],
    },
    {
      name: "the unloaded start of an edge day as its own part when another conversation opens the window",
      items: [message("m6", "2026-12-10", "conv_b"), message("m7", "2026-12-10"), message("m8", "2026-12-10")],
      days: [
        mapDay("2026-12-09", "conv_a"),
        mapDay("2026-12-10", "conv_b", "m6"),
        mapDay("2026-12-10", "conv_a", "m3"),
      ],
      parts: ["older first_2026-12-09_conv_a", "older m3", "m7 1-2"],
    },
    {
      name: "one part for an edge day run that continues into the loaded window",
      items: [message("m7", "2026-12-10"), message("m8", "2026-12-10"), message("m9", "2026-12-10", "conv_b")],
      days: [mapDay("2026-12-10", "conv_a", "m3"), mapDay("2026-12-10", "conv_b", "m9")],
      parts: ["older m3"],
    },
    {
      name: "the edge day's part when only its unloaded messages belong to the conversation",
      items: [message("m7", "2026-12-10", "conv_b"), message("m8", "2026-12-11", "conv_b")],
      days: [mapDay("2026-12-10", "conv_a", "m3"), mapDay("2026-12-10", "conv_b", "m7")],
      parts: ["older m3"],
    },
    {
      name: "the first loaded run as its own part when it starts after the edge day",
      items: [message("n1", "2026-12-10", null), message("m5", "2026-12-12")],
      days: [mapDay("2026-12-10", "conv_a", "first_a_10"), mapDay("2026-12-12", "conv_a", "m5")],
      parts: ["older first_a_10", "m5 1-1"],
    },
    {
      name: "a fully loaded edge day once",
      items: [message("m3", "2026-12-10"), message("m4", "2026-12-10", "conv_b")],
      days: [mapDay("2026-12-10", "conv_a", "m3"), mapDay("2026-12-10", "conv_b", "m4")],
      parts: ["m3 0-0"],
    },
    {
      name: "only map days when the conversation has nothing loaded",
      items: [message("m1", "2026-12-10", "conv_b")],
      days: [mapDay("2026-12-01", "conv_a"), mapDay("2026-12-10", "conv_b", "m1"), mapDay("2026-12-20", "conv_a")],
      parts: ["older first_2026-12-01_conv_a", "newer first_2026-12-20_conv_a"],
    },
    {
      name: "every map day as older history when nothing is loaded",
      items: [other(null)],
      days: [mapDay("2026-12-01", "conv_a"), mapDay("2026-12-02", "conv_b"), mapDay("2026-12-03", "conv_a")],
      parts: ["older first_2026-12-01_conv_a", "older first_2026-12-03_conv_a"],
    },
    {
      name: "no parts for a conversation the stream has never seen",
      items: [message("m1", "2026-12-10", "conv_b")],
      days: [mapDay("2026-12-10", "conv_b", "m1")],
      parts: [],
    },
  ])("should find $name", ({ items, days, parts }) => {
    expect(shape(conversationParts(items, days, "conv_a"))).toEqual(parts)
  })

  it("should keep a part's key when older history loads above it", () => {
    const days = [mapDay("2026-12-11", "conv_a", "m1"), mapDay("2026-12-11", "conv_b", "m2")]
    const before = conversationParts([message("m5", "2026-12-12")], days, "conv_a")
    const after = conversationParts(
      [message("m1", "2026-12-11"), message("m2", "2026-12-11", "conv_b"), message("m5", "2026-12-12")],
      days,
      "conv_a"
    )
    expect({ before: shape(before), after: shape(after) }).toEqual({
      before: ["older m1", "m5 0-0"],
      after: ["m1 0-0", "m5 2-2"],
    })
  })
})

describe("stepping through parts", () => {
  const items = [
    other("2026-12-12"),
    message("m1", "2026-12-12"),
    message("m2", "2026-12-12", "conv_b"),
    message("m3", "2026-12-12"),
    message("m4", "2026-12-12"),
    message("m5", "2026-12-12", "conv_b"),
    message("m6", "2026-12-12", "conv_b"),
    message("m7", "2026-12-12"),
    message("m8", "2026-12-12", "conv_b"),
    message("m9", "2026-12-12", "conv_b"),
  ]
  const parts = conversationParts(
    items,
    [mapDay("2026-12-01", "conv_a"), mapDay("2026-12-12", "conv_a", "m1"), mapDay("2026-12-20", "conv_a")],
    "conv_a"
  )
  const OLDER = 0
  const M1 = 1
  const M3 = 2
  const M7 = 3
  const NEWER = 4

  it.each([
    {
      name: "the part before when the current part starts on screen",
      viewport: { top: 3, last: 6 },
      steps: { position: M3, previous: M1, next: M7 },
    },
    {
      name: "the part before when the current part starts low on the screen",
      viewport: { top: 1, last: 3 },
      steps: { position: M3, previous: M1, next: M7 },
    },
    {
      name: "the current part's start when the person is inside it below its start",
      viewport: { top: 4, last: 5 },
      steps: { position: M3, previous: M3, next: M7 },
    },
    {
      name: "the current part's start when the top of its first message is cut off by the top of the screen",
      viewport: { top: 4, last: 4 },
      steps: { position: M3, previous: M3, next: M7 },
    },
    {
      name: "the start of the part last passed when the screen is in a gap after it",
      viewport: { top: 5, last: 6 },
      steps: { position: M3, previous: M3, next: M7 },
    },
    {
      name: "older history when the screen is above the first loaded part",
      viewport: { top: 0, last: 0 },
      steps: { position: OLDER, previous: OLDER, next: M1 },
    },
    {
      name: "the last loaded part's start when the screen is below it",
      viewport: { top: 8, last: 9 },
      steps: { position: M7, previous: M7, next: NEWER },
    },
  ])("should step from the screen to $name", ({ viewport, steps }) => {
    expect(screenSteps(parts, viewport)).toEqual(steps)
  })

  it("should offer only the first part when every part is below the screen", () => {
    const below = conversationParts([message("m1", "2026-12-12", "conv_b"), message("m2", "2026-12-12")], [], "conv_a")
    expect(screenSteps(below, { top: 0, last: 0 })).toEqual({ position: -1, previous: null, next: 0 })
  })

  it.each([
    {
      name: "around a remembered part in unloaded history",
      anchor: { messageId: "first_2026-12-20_conv_a", day: "2026-12-20", restart: false },
      steps: { position: NEWER, previous: M7, next: null },
    },
    {
      name: "to a remembered part's start when it says to restart",
      anchor: { messageId: "m3", day: "2026-12-12", restart: true },
      steps: { position: M3, previous: M3, next: M7 },
    },
    {
      name: "to the start of the part holding a remembered message inside it",
      anchor: { messageId: "m4", day: "2026-12-12", restart: false },
      steps: { position: M3, previous: M3, next: M7 },
    },
    {
      name: "nowhere when the remembered message is in no part",
      anchor: { messageId: "gone", day: "2026-12-05", restart: false },
      steps: null,
    },
  ])("should step $name", ({ anchor, steps }) => {
    expect(rememberedSteps(parts, items, anchor)).toEqual(steps)
  })

  it("should keep a remembered part current when older history loads above it and shifts every index", () => {
    const days = [mapDay("2026-12-10", "conv_a", "m1"), mapDay("2026-12-11", "conv_a", "m3")]
    const beforeItems = [message("m3", "2026-12-11"), message("m4", "2026-12-11", "conv_b")]
    const afterItems = [
      message("m1", "2026-12-10"),
      message("m2", "2026-12-10", "conv_b"),
      message("m3", "2026-12-11"),
      message("m4", "2026-12-11", "conv_b"),
    ]
    const anchor = { messageId: "m3", day: "2026-12-11", restart: false }
    expect({
      before: rememberedSteps(conversationParts(beforeItems, days, "conv_a"), beforeItems, anchor),
      after: rememberedSteps(conversationParts(afterItems, days, "conv_a"), afterItems, anchor),
    }).toEqual({
      before: { position: 1, previous: 0, next: null },
      after: { position: 1, previous: 0, next: null },
    })
  })

  it("should find a remembered message in its day's part when that day is only partly loaded and the part replaces its run", () => {
    const days = [mapDay("2026-12-11", "conv_a", "m1"), mapDay("2026-12-12", "conv_a", "m5")]
    const anchor = { messageId: "m5", day: "2026-12-12", restart: false }
    const beforeItems = [
      message("m5", "2026-12-12"),
      message("m6", "2026-12-12", "conv_b"),
      message("m7", "2026-12-12"),
    ]
    const afterItems = [message("m2", "2026-12-11"), ...beforeItems]
    const before = conversationParts(beforeItems, days, "conv_a")
    const after = conversationParts(afterItems, days, "conv_a")
    expect({
      before: { parts: shape(before), steps: rememberedSteps(before, beforeItems, anchor) },
      after: { parts: shape(after), steps: rememberedSteps(after, afterItems, anchor) },
    }).toEqual({
      before: { parts: ["older m1", "m5 0-0", "m7 2-2"], steps: { position: 1, previous: 0, next: 2 } },
      after: { parts: ["older m1", "m7 3-3"], steps: { position: 0, previous: 0, next: 1 } },
    })
  })

  it("should remember the current part, restarting it only when Previous would have restarted it", () => {
    expect({
      onItsStart: anchorOf(parts, screenSteps(parts, { top: 3, last: 6 })),
      insideIt: anchorOf(parts, screenSteps(parts, { top: 4, last: 5 })),
      nowhere: anchorOf(parts, { position: -1, previous: null, next: 0 }),
    }).toEqual({
      onItsStart: { messageId: "m3", day: "2026-12-12", restart: false },
      insideIt: { messageId: "m3", day: "2026-12-12", restart: true },
      nowhere: null,
    })
  })
})
