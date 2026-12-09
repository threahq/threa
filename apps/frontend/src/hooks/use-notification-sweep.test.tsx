import type { ReactNode } from "react"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { WorkspaceBootstrap } from "@threahq/types"
import { db } from "@/db"
import * as notificationSweepModule from "@/lib/notification-sweep"
import { workspaceKeys } from "./use-workspaces"
import { useNotificationSweep } from "./use-notification-sweep"

describe("useNotificationSweep", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.unreadState.clear()
  })

  it("should not sweep until this page load's bootstrap fetch has populated the keep-set", async () => {
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_previous_session: 3 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
    } as never)
    const sweep = vi.spyOn(notificationSweepModule, "sweepStaleStreamNotifications").mockResolvedValue(undefined)
    const queryClient = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )

    renderHook(() => useNotificationSweep("ws_1"), { wrapper })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const beforeFetch = [...sweep.mock.calls]

    act(() => {
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
        unreadCounts: { stream_unread: 1 },
        unreadActivities: [],
      } as unknown as WorkspaceBootstrap)
    })
    await waitFor(() => expect(sweep).toHaveBeenCalled())

    expect({ beforeFetch, afterFetch: sweep.mock.calls }).toEqual({
      beforeFetch: [],
      afterFetch: [["ws_1", new Set(["stream_unread"])]],
    })
  })
})
