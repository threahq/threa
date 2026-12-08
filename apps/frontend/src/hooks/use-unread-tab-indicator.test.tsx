import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { StreamTypes } from "@threahq/types"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { useUnreadTabIndicator } from "./use-unread-tab-indicator"

const WS = "ws_1"

function setup(unreadCounts: Record<string, number>, mutedStreamIds: string[] = []) {
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue({
    unreadCounts,
    mutedStreamIds,
  } as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
    { id: "stream_channel", type: StreamTypes.CHANNEL },
    { id: "stream_aside", type: StreamTypes.ASIDE },
    { id: "stream_aside_thread", type: StreamTypes.THREAD, rootStreamId: "stream_aside" },
  ] as never)
}

beforeEach(() => {
  document.title = "Threa"
})

afterEach(() => vi.restoreAllMocks())

describe("useUnreadTabIndicator", () => {
  it("never counts an aside's unread, nor a thread's inside it — a pull surface lights no badge", () => {
    setup({ stream_channel: 2, stream_aside: 5, stream_aside_thread: 4 })
    renderHook(() => useUnreadTabIndicator(WS))
    expect(document.title).toBe("(2) | Threa")
  })
})
