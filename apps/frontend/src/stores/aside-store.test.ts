import { describe, it, expect, beforeEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import {
  asideOpenDraft,
  asidePendingAgentBlocksForTest,
  closeAside,
  getAsideState,
  openAside,
  queueAsideAgentBlock,
  resetAsideStoreCache,
  setAsideOpenDraft,
  useAsideForHost,
} from "./aside-store"

const open = {
  hostKey: "/w/ws_1/s/stream_host",
  hostStreamId: "stream_host",
  asideId: "stream_aside",
  originScope: "stream:stream_host",
} as const

beforeEach(() => resetAsideStoreCache())

describe("aside-store", () => {
  it("should expose the open aside to its host page only", () => {
    const host = renderHook(() => useAsideForHost(open.hostKey))
    const other = renderHook(() => useAsideForHost("/w/ws_1/s/stream_other"))

    act(() => openAside(open))

    expect(host.result.current).toEqual(open)
    expect(other.result.current).toBeNull()
  })

  it("should hold the open draft for the aside, not for whichever surface is showing it", () => {
    // The pane and the phone sheet are different components: anything a
    // surface owned outright would be destroyed crossing between them.
    openAside(open)
    setAsideOpenDraft(open.asideId, "aside:stream_aside:draft_1")

    closeAside()
    openAside(open)
    expect(asideOpenDraft(open.asideId)).toBe("aside:stream_aside:draft_1")
    expect(asideOpenDraft("stream_other")).toBeNull()
  })

  it("should drop a block still queued for an editor when the aside is closed", () => {
    const block = { authorId: "persona_01ARIADNE", authorName: "Ariadne", content: [] }
    openAside(open)
    queueAsideAgentBlock(open.asideId, block)
    expect(asidePendingAgentBlocksForTest(open.asideId)).toEqual([block])

    // Reopening hours later must not append a block queued for a draft the
    // editor never got around to hydrating.
    closeAside()
    openAside(open)
    expect(asidePendingAgentBlocksForTest(open.asideId)).toEqual([])
  })

  it("should forget everything on an account switch", () => {
    openAside(open)
    setAsideOpenDraft(open.asideId, "aside:stream_aside:draft_1")
    resetAsideStoreCache()
    expect(getAsideState()).toBeNull()
    expect(asideOpenDraft(open.asideId)).toBeNull()
  })
})
