import { afterEach, describe, it, expect, vi } from "vitest"
import { requestBlockFocus, subscribeBlockFocus, takeBlockFocus } from "./block-focus"

afterEach(() => {
  vi.useRealTimers()
})

describe("block focus", () => {
  it("should hand the requested block over once when the doc takes it", () => {
    requestBlockFocus("stream_plan", "blk_intro")

    expect([takeBlockFocus("stream_plan"), takeBlockFocus("stream_plan")]).toEqual(["blk_intro", null])
  })
})

describe("block focus subscription", () => {
  it("should hand only the subscribed doc's requests to its listener, taking them, until it unsubscribes", () => {
    const heard: string[] = []
    const unsubscribe = subscribeBlockFocus("stream_plan", (blockId) => heard.push(blockId))

    requestBlockFocus("stream_plan", "blk_intro")
    requestBlockFocus("stream_notes", "blk_summary")
    unsubscribe()
    requestBlockFocus("stream_plan", "blk_outro")

    expect({
      heard,
      plan: takeBlockFocus("stream_plan"),
      notes: takeBlockFocus("stream_notes"),
    }).toEqual({ heard: ["blk_intro"], plan: "blk_outro", notes: "blk_summary" })
  })
})
