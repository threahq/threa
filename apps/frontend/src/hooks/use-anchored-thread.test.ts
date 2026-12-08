import { describe, it, expect, vi, afterEach } from "vitest"
import { renderHook } from "@testing-library/react"
import { StreamTypes } from "@threahq/types"
import type { CachedStream } from "@/db"
import * as workspaceStore from "@/stores/workspace-store"
import { useAnchoredThreadId } from "./use-anchored-thread"

function thread(id: string, parentStreamId: string, anchor: Partial<CachedStream>): CachedStream {
  return { id, workspaceId: "ws_1", type: StreamTypes.THREAD, parentStreamId, ...anchor } as CachedStream
}

function seed(streams: CachedStream[]) {
  vi.spyOn(workspaceStore, "useWorkspaceStreamsRaw").mockReturnValue(streams)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("useAnchoredThreadId", () => {
  it("finds the thread anchored on a card event", () => {
    seed([thread("stream_thread", "stream_host", { parentAnchorId: "event_card" })])
    const { result } = renderHook(() => useAnchoredThreadId("ws_1", "stream_host", "event_card"))
    expect(result.current).toBe("stream_thread")
  })

  it("falls back to the legacy message anchor on rows cached before parentAnchorId", () => {
    seed([thread("stream_thread", "stream_host", { parentMessageId: "msg_1" })])
    const { result } = renderHook(() => useAnchoredThreadId("ws_1", "stream_host", "msg_1"))
    expect(result.current).toBe("stream_thread")
  })
})
