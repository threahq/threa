import { describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import type { ConversationWithStaleness } from "@threahq/types"
import { SyncEngineContext, type SyncEngine } from "@/sync/sync-engine"
import { useBoardStreamSubscriptions } from "./use-board-stream-subscriptions"
import type { BoardViewPost } from "./use-stable-board-view"

function makePost(conversationId: string, streamId: string): BoardViewPost {
  return {
    conversation: { id: conversationId, streamId, messageIds: [] } as unknown as ConversationWithStaleness,
    openingMessage: null,
    recentMessages: [],
    totalReplies: 0,
  } as unknown as BoardViewPost
}

function harness() {
  const setBoardStreamIds = vi.fn()
  const engine = { setBoardStreamIds } as unknown as SyncEngine
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncEngineContext.Provider value={engine}>{children}</SyncEngineContext.Provider>
  )
  return { setBoardStreamIds, wrapper }
}

describe("useBoardStreamSubscriptions", () => {
  it("declares each on-screen card's stream to the engine, deduped", () => {
    const { setBoardStreamIds, wrapper } = harness()
    const posts = [makePost("conv_1", "stream_a"), makePost("conv_2", "stream_b"), makePost("conv_3", "stream_a")]

    renderHook(() => useBoardStreamSubscriptions(posts), { wrapper })

    expect(setBoardStreamIds).toHaveBeenCalledWith(["stream_a", "stream_b"])
  })

  it("should declare every member stream of a card when its conversation spans threads", () => {
    const { setBoardStreamIds, wrapper } = harness()
    const posts = [{ ...makePost("conv_1", "stream_root"), streamIds: ["stream_root", "stream_thread"] }]

    renderHook(() => useBoardStreamSubscriptions(posts), { wrapper })

    expect(setBoardStreamIds.mock.calls).toEqual([[["stream_root", "stream_thread"]]])
  })

  it("should keep one feed's streams declared when another feed on the same engine unmounts", () => {
    const { setBoardStreamIds, wrapper } = harness()
    const pagePosts = [makePost("conv_1", "stream_a")]
    const panePosts = [makePost("conv_2", "stream_b")]

    renderHook(() => useBoardStreamSubscriptions(pagePosts), { wrapper })
    const pane = renderHook(() => useBoardStreamSubscriptions(panePosts), { wrapper })
    pane.unmount()

    expect(setBoardStreamIds.mock.calls).toEqual([[["stream_a"]], [["stream_a", "stream_b"]], [["stream_a"]]])
  })
})
