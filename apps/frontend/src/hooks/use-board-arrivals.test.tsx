import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { db, type CachedEvent } from "@/db"
import { useBoardArrivals } from "./use-board-arrivals"
import { __clearBoardRailRegistry } from "./use-board-card-messages"
import type { BoardArrival, BoardViewPost } from "./use-stable-board-view"

const WS = "ws_1"
const VIEWER = "usr_viewer"
const REPLIED_AT = 1_700_000_000_000

function arrival(kind: BoardArrival["kind"], id: string, messageIds: string[]): BoardArrival {
  return {
    kind,
    activityMs: REPLIED_AT,
    post: {
      streamIds: [],
      openingMessage: { id: messageIds[0], createdAt: new Date(REPLIED_AT).toISOString() },
      conversation: { id, streamId: `stream_${id}`, messageIds, lastActivityAt: new Date(REPLIED_AT).toISOString() },
    } as unknown as BoardViewPost,
  }
}

function reply(id: string, conversationId: string, actorId: string): CachedEvent {
  return {
    id: `evt_${id}`,
    workspaceId: WS,
    streamId: `stream_${conversationId}`,
    sequence: "1",
    _sequenceNum: 1,
    eventType: "message_created",
    payload: { messageId: id, contentMarkdown: id, reactions: {} },
    actorId,
    actorType: "user",
    createdAt: new Date(REPLIED_AT + 20).toISOString(),
    _cachedAt: 1,
  } as CachedEvent
}

function mount(
  arrivals: BoardArrival[],
  {
    ready = [],
    held = [],
    onScreen = [],
    restoredAtMs = 0,
  }: { ready?: string[]; held?: string[]; onScreen?: string[]; restoredAtMs?: number } = {}
) {
  const settle = vi.fn()
  const place = vi.fn()
  const scroller = document.createElement("div")
  const props = {
    workspaceId: WS,
    viewerId: VIEWER,
    view: { arrivals, settle, place, restoredAtMs },
    ready: new Set(ready),
    held: new Set(held),
    active: true,
    scrollerRef: { current: scroller },
    readCardsOnScreen: () => ({ ids: new Set(onScreen), first: onScreen[0] ?? null }),
  }
  renderHook(() => useBoardArrivals(props))
  return { settle, place, scroller }
}

beforeEach(async () => {
  __clearBoardRailRegistry()
  await db.events.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("useBoardArrivals", () => {
  it("should move a card another person replied to, and leave the one the viewer replied to", async () => {
    await db.events.bulkPut([reply("msg_2", "theirs", "usr_other"), reply("msg_3", "own", VIEWER)])
    const theirs = arrival("moved", "theirs", ["msg_1", "msg_2"])
    const own = arrival("moved", "own", ["msg_3", "msg_1"])

    const moved = mount([theirs], { ready: ["theirs"], onScreen: ["top"] })
    const stayed = mount([own], { ready: ["own"], onScreen: ["top"] })

    await waitFor(() => expect(moved.place).toHaveBeenCalledWith([theirs], "top", expect.any(Function)))
    await waitFor(() => expect(stayed.settle).toHaveBeenCalledWith([own]))
    expect(moved.settle).not.toHaveBeenCalled()
    expect(stayed.place).not.toHaveBeenCalled()
  })

  it.each([
    ["on screen", { onScreen: ["conv"] }],
    ["held by a composer", { held: ["conv"] }],
  ])("should keep a card in place when it is %s", (_, use) => {
    const activity = arrival("moved", "conv", ["msg_1"])
    const { settle, place } = mount([activity], use)
    expect(settle).toHaveBeenCalledWith([activity])
    expect(place).not.toHaveBeenCalled()
  })

  it.each([
    ["a conversation the viewer just started as their own", ["msg_2"], 0, "own"],
    ["an older one the viewer replied to without counting it", ["msg_1", "msg_2"], 0, "gap"],
    ["one the viewer started before coming back without counting it", ["msg_2"], REPLIED_AT + 1, "gap"],
  ])("should add %s", async (_, messageIds, restoredAtMs, kind) => {
    await db.events.put(reply("msg_2", "own", VIEWER))
    const own = arrival("new", "own", messageIds)
    const { place } = mount([own], { ready: ["own"], onScreen: ["top"], restoredAtMs })
    await waitFor(() => expect(place).toHaveBeenCalledWith([{ ...own, kind }], "top", expect.any(Function)))
  })

  it("should wait for a new card to load, and place it anyway when that takes too long", async () => {
    await db.events.put(reply("msg_1", "loaded", "usr_other"))
    const loaded = arrival("new", "loaded", ["msg_1"])
    const slow = arrival("new", "slow", ["msg_2"])
    const { place } = mount([slow, loaded], { ready: ["loaded"], onScreen: ["top"] })
    await waitFor(() => expect(place.mock.calls.map(([arrivals]) => arrivals)).toEqual([[loaded]]))

    vi.useFakeTimers()
    const waiting = mount([slow], { onScreen: ["top"] })
    act(() => void vi.advanceTimersByTime(4_900))
    expect(waiting.place).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(200))
    expect(waiting.place).toHaveBeenCalledWith([slow], "top", expect.any(Function))
  })

  it("should hold arrivals while the reader is scrolling", () => {
    vi.useFakeTimers()
    const slow = arrival("new", "slow", ["msg_1"])
    const { place, scroller } = mount([slow])
    act(() => void vi.advanceTimersByTime(4_900))
    scroller.dispatchEvent(new Event("scroll"))
    act(() => void vi.advanceTimersByTime(120))
    expect(place).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(200))
    expect(place).toHaveBeenCalledTimes(1)
  })
})
