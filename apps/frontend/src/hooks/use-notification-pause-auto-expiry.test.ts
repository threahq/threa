import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useNotificationPauseAutoExpiry } from "./use-notification-pause-auto-expiry"
import * as useWorkspacesModule from "./use-workspaces"

describe("useNotificationPauseAutoExpiry", () => {
  const mutate = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    mutate.mockReset()
    vi.spyOn(useWorkspacesModule, "useResumeNotifications").mockReturnValue({
      mutate,
    } as unknown as ReturnType<typeof useWorkspacesModule.useResumeNotifications>)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("resumes notifications when a timed pause lapses", () => {
    const until = new Date(Date.now() + 60_000).toISOString()
    renderHook(() =>
      useNotificationPauseAutoExpiry("ws_1", {
        notificationsPausedUntil: until,
        notificationsPausedIndefinitely: false,
      })
    )

    expect(mutate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(mutate).toHaveBeenCalledWith(undefined, expect.objectContaining({ onError: expect.any(Function) }))
  })

  it("does not schedule a resume for an indefinite pause", () => {
    renderHook(() =>
      useNotificationPauseAutoExpiry("ws_1", {
        notificationsPausedUntil: null,
        notificationsPausedIndefinitely: true,
      })
    )
    vi.advanceTimersByTime(10 * 60_000)
    expect(mutate).not.toHaveBeenCalled()
  })

  it("should not resume when the pause ends beyond the setTimeout ceiling", () => {
    const until = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString()
    renderHook(() =>
      useNotificationPauseAutoExpiry("ws_1", {
        notificationsPausedUntil: until,
        notificationsPausedIndefinitely: false,
      })
    )
    vi.advanceTimersByTime(60_000)
    expect(mutate).not.toHaveBeenCalled()
  })
})
