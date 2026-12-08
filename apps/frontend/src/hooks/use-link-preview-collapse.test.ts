import { describe, it, expect, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useLinkPreviewCollapse } from "./use-link-preview-collapse"
import { hydrateCollapseCache, __resetCollapseCacheForTests } from "@/lib/markdown/collapse-cache"
import { db } from "@/db"

describe("useLinkPreviewCollapse", () => {
  beforeEach(async () => {
    await db.linkPreviewCollapse.clear()
  })

  it("persists expansion per `(messageId, previewId)` and survives remount", async () => {
    const { result, unmount } = renderHook(() => useLinkPreviewCollapse("msg_1", "preview_1"))

    act(() => {
      result.current.toggle()
    })

    await waitFor(() => {
      expect(result.current.expanded).toBe(true)
    })

    const stored = await db.linkPreviewCollapse.get("msg_1:preview_1")
    expect(stored?.expanded).toBe(true)
    expect(stored?.messageId).toBe("msg_1")
    expect(stored?.previewId).toBe("preview_1")

    unmount()

    // Drop the in-memory cache and rehydrate from IDB so the remount exercises
    // the actual persisted-state restore path, not just the still-warm Map.
    __resetCollapseCacheForTests()
    await hydrateCollapseCache()

    const { result: remounted } = renderHook(() => useLinkPreviewCollapse("msg_1", "preview_1"))
    await waitFor(() => {
      expect(remounted.current.expanded).toBe(true)
    })
  })
})
