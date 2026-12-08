import { describe, expect, test } from "bun:test"
import {
  UnknownPerfProfileError,
  messagesForMissedEntries,
  parseProfile,
  planSeed,
  WORKSPACE_WIDE_MESSAGES_PER_STREAM,
  WORKSPACE_WIDE_STREAM_COUNT,
  type ExistingState,
} from "./lib/perf-seed-plan"

const wideKey = (i: number) => `perf-wide-${String(i + 1).padStart(2, "0")}`

const empty: ExistingState = { messageCounts: {} }

describe("parseProfile", () => {
  test("an unknown profile fails loudly (INV-11)", () => {
    expect(() => parseProfile("thread-9000")).toThrow(UnknownPerfProfileError)
    expect(() => parseProfile("missed-entries")).toThrow(UnknownPerfProfileError)
    expect(() => parseProfile("missed-entries=0")).toThrow(UnknownPerfProfileError)
    expect(() => parseProfile("missed-entries=100001")).toThrow(UnknownPerfProfileError)
    expect(() => parseProfile("")).toThrow(UnknownPerfProfileError)
  })
})

describe("messagesForMissedEntries", () => {
  test("sizes a batch off the >=3-entries-per-message floor, never below one message", () => {
    expect([1, 10, 50, 199, 200].map(messagesForMissedEntries)).toEqual([1, 4, 17, 67, 67])
  })
})

describe("planSeed — each profile plans the documented operation counts", () => {
  test("thread-500: an anchor message in a channel, then 500 replies in a thread under it", () => {
    expect(planSeed(parseProfile("thread-500"), empty)).toEqual([
      { kind: "createStream", key: "perf-thread-500", streamKind: "channel" },
      { kind: "postMessages", key: "perf-thread-500", from: 1, count: 1 },
      { kind: "createStream", key: "perf-thread-500-thread", streamKind: "thread", parentKey: "perf-thread-500" },
      { kind: "postMessages", key: "perf-thread-500-thread", from: 1, count: 500 },
    ])
  })

  test("missed-entries plans a head-delta advance carrying the run marker", () => {
    expect(planSeed(parseProfile("missed-entries=199"), empty, "run-a")).toEqual([
      { kind: "createStream", key: "perf-missed-entries", streamKind: "channel" },
      { kind: "advanceSyncLog", key: "perf-missed-entries", entries: 199, runMarker: "run-a" },
    ])
  })

  test("missed-entries without a run marker fails loudly (INV-11)", () => {
    expect(() => planSeed(parseProfile("missed-entries=10"), empty)).toThrow(/runMarker/)
  })
})

describe("planSeed — a partially seeded workspace tops up rather than duplicating", () => {
  test("an existing stream is not recreated and only the shortfall is posted", () => {
    expect(planSeed(parseProfile("large-stream"), { messageCounts: { "perf-large-stream": 4990 } })).toEqual([
      { kind: "postMessages", key: "perf-large-stream", from: 4991, count: 10 },
    ])
  })

  test("workspace-wide tops up a partially seeded workspace", () => {
    const plan = planSeed(parseProfile("workspace-wide"), {
      messageCounts: { [wideKey(0)]: WORKSPACE_WIDE_MESSAGES_PER_STREAM, [wideKey(1)]: 0 },
    })
    expect(plan.filter((op) => op.key === wideKey(0))).toEqual([])
    expect(plan.filter((op) => op.key === wideKey(1))).toEqual([
      { kind: "postMessages", key: wideKey(1), from: 1, count: WORKSPACE_WIDE_MESSAGES_PER_STREAM },
    ])
    const createdKeys = plan.filter((op) => op.kind === "createStream").map((op) => op.key)
    expect(createdKeys).toHaveLength(WORKSPACE_WIDE_STREAM_COUNT - 2)
    expect(createdKeys).not.toContain(wideKey(0))
    expect(createdKeys).not.toContain(wideKey(1))
  })
})
