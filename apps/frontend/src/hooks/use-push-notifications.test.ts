import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { getDeviceKey, usePushNotifications } from "./use-push-notifications"
import { api } from "@/api/client"
import { toast } from "sonner"

const swDescriptor = Object.getOwnPropertyDescriptor(navigator, "serviceWorker")
const notificationDescriptor = Object.getOwnPropertyDescriptor(window, "Notification")

function fakeSubscription(
  endpoint = "https://push.example/sub-1",
  keys: { p256dh?: string; auth?: string } = { p256dh: "p256dh-key", auth: "auth-key" }
) {
  return {
    endpoint,
    options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
    toJSON: () => ({ endpoint, keys }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  }
}

function installBrowserPush(existingSubscription: ReturnType<typeof fakeSubscription> | null) {
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existingSubscription),
    subscribe: vi.fn().mockResolvedValue(fakeSubscription()),
  }
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { ready: Promise.resolve({ pushManager }) },
  })
  Object.defineProperty(window, "Notification", {
    configurable: true,
    value: { permission: "granted", requestPermission: vi.fn() },
  })
  return pushManager
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  if (swDescriptor) {
    Object.defineProperty(navigator, "serviceWorker", swDescriptor)
  } else {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
  }
  if (notificationDescriptor) {
    Object.defineProperty(window, "Notification", notificationDescriptor)
  } else {
    delete (window as { Notification?: unknown }).Notification
  }
})

describe("usePushNotifications", () => {
  it("reflects an existing browser subscription before the backend handshake completes", async () => {
    installBrowserPush(fakeSubscription())
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}))
    const post = vi.spyOn(api, "post").mockResolvedValue(undefined)

    const { result } = renderHook(() => usePushNotifications("ws_1"))

    await waitFor(() => expect(result.current.isSubscribed).toBe(true))
    expect(result.current.status).toBe("subscribing")
    expect(post).not.toHaveBeenCalled()
  })

  describe("when a background refresh fails", () => {
    const MATCHING_VAPID = { vapidPublicKey: "AQID", enabled: true }

    async function subscribedThenRefreshFailing(refreshedBinding: ReturnType<typeof fakeSubscription>) {
      const pushManager = installBrowserPush(fakeSubscription())
      vi.spyOn(api, "get").mockResolvedValue(MATCHING_VAPID)
      const post = vi
        .spyOn(api, "post")
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("network down"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      const { result } = renderHook(() => usePushNotifications("ws_1"))
      await waitFor(() => expect(result.current.status).toBe("subscribed"))

      pushManager.getSubscription.mockResolvedValue(refreshedBinding)
      window.dispatchEvent(new Event("pushsubscriptionchanged"))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(result.current.status).not.toBe("subscribing"))
      return {
        state: { isSubscribed: result.current.isSubscribed, status: result.current.status },
        endpoints: post.mock.calls.map((call) => (call[1] as { endpoint: string }).endpoint),
      }
    }

    it("should keep the binding the backend already confirmed", async () => {
      expect(await subscribedThenRefreshFailing(fakeSubscription())).toEqual({
        state: { isSubscribed: true, status: "subscribed" },
        endpoints: ["https://push.example/sub-1", "https://push.example/sub-1"],
      })
    })

    it("should not keep rotated keys registered when the handshake fails before reaching the backend", async () => {
      const pushManager = installBrowserPush(fakeSubscription())
      vi.spyOn(api, "get").mockResolvedValueOnce(MATCHING_VAPID).mockRejectedValueOnce(new Error("network down"))
      const post = vi.spyOn(api, "post").mockResolvedValue(undefined)
      vi.spyOn(console, "error").mockImplementation(() => {})
      const { result } = renderHook(() => usePushNotifications("ws_1"))
      await waitFor(() => expect(result.current.status).toBe("subscribed"))

      pushManager.getSubscription.mockResolvedValue(
        fakeSubscription("https://push.example/sub-1", { p256dh: "p256dh-rotated", auth: "auth-key" })
      )
      await act(() => result.current.retry())

      expect({
        isSubscribed: result.current.isSubscribed,
        status: result.current.status,
        posts: post.mock.calls.length,
      }).toEqual({
        isSubscribed: false,
        status: "error",
        posts: 1,
      })
    })

    it("should keep rotated keys once the backend confirmed them", async () => {
      const pushManager = installBrowserPush(fakeSubscription())
      vi.spyOn(api, "get").mockResolvedValue(MATCHING_VAPID)
      const post = vi
        .spyOn(api, "post")
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("network down"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      const { result } = renderHook(() => usePushNotifications("ws_1"))
      await waitFor(() => expect(result.current.status).toBe("subscribed"))

      pushManager.getSubscription.mockResolvedValue(
        fakeSubscription("https://push.example/sub-1", { p256dh: "p256dh-rotated", auth: "auth-rotated" })
      )
      window.dispatchEvent(new Event("pushsubscriptionchanged"))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(result.current.status).toBe("subscribed"))
      window.dispatchEvent(new Event("pushsubscriptionchanged"))
      await waitFor(() => expect(post).toHaveBeenCalledTimes(3))
      await waitFor(() => expect(result.current.status).not.toBe("subscribing"))

      expect({
        isSubscribed: result.current.isSubscribed,
        status: result.current.status,
        keys: post.mock.calls.map((call) => (call[1] as { p256dh: string }).p256dh),
      }).toEqual({
        isSubscribed: true,
        status: "subscribed",
        keys: ["p256dh-key", "p256dh-rotated", "p256dh-rotated"],
      })
    })
  })

  it("drops the optimistic subscribed state when the handshake fails", async () => {
    installBrowserPush(fakeSubscription())
    vi.spyOn(api, "get").mockRejectedValue(new Error("network down"))
    vi.spyOn(console, "error").mockImplementation(() => {})

    const { result } = renderHook(() => usePushNotifications("ws_1"))

    await waitFor(() => expect(result.current.status).toBe("error"))
    expect(result.current.isSubscribed).toBe(false)
  })

  it("should re-subscribe when the liveness check finds the browser subscription gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const pushManager = installBrowserPush(fakeSubscription())
      vi.spyOn(api, "get").mockResolvedValue({ vapidPublicKey: "AQID", enabled: true })
      const post = vi.spyOn(api, "post").mockResolvedValue(undefined)
      const { result } = renderHook(() => usePushNotifications("ws_1"))
      await waitFor(() => expect(result.current.status).toBe("subscribed"))

      pushManager.getSubscription.mockResolvedValue(null)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000)
      })
      await waitFor(() => expect(post).toHaveBeenCalledTimes(2))

      expect({ browserSubscribes: pushManager.subscribe.mock.calls.length, status: result.current.status }).toEqual({
        browserSubscribes: 1,
        status: "subscribed",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("should keep the old browser subscription when subscribing with a rotated VAPID key fails", async () => {
    const stale = fakeSubscription()
    const pushManager = installBrowserPush(stale)
    pushManager.subscribe.mockRejectedValue(new DOMException("push service unreachable", "AbortError"))
    vi.spyOn(api, "get").mockResolvedValue({ vapidPublicKey: "BAUG", enabled: true })
    vi.spyOn(api, "post").mockResolvedValue(undefined)
    vi.spyOn(console, "error").mockImplementation(() => {})

    const { result } = renderHook(() => usePushNotifications("ws_1"))
    await waitFor(() => expect(result.current.status).toBe("error"))

    expect({
      browserSubscribes: pushManager.subscribe.mock.calls.length,
      staleUnsubscribes: stale.unsubscribe.mock.calls.length,
    }).toEqual({
      browserSubscribes: 1,
      staleUnsubscribes: 0,
    })
  })

  it("should leave the browser push subscription alive when unsubscribing one workspace", async () => {
    const subscription = fakeSubscription()
    installBrowserPush(subscription)
    vi.spyOn(api, "get").mockResolvedValue({ vapidPublicKey: "AQID", enabled: true })
    const post = vi.spyOn(api, "post").mockResolvedValue(undefined)
    const { result } = renderHook(() => usePushNotifications("ws_1"))
    await waitFor(() => expect(result.current.status).toBe("subscribed"))

    await act(() => result.current.unsubscribe())

    expect({
      lastPost: post.mock.calls.at(-1),
      browserUnsubscribes: subscription.unsubscribe.mock.calls.length,
    }).toEqual({
      lastPost: ["/api/workspaces/ws_1/push/unsubscribe", { endpoint: "https://push.example/sub-1" }],
      browserUnsubscribes: 0,
    })
  })

  it("should toast and stay subscribed when turning push off fails", async () => {
    installBrowserPush(fakeSubscription())
    vi.spyOn(api, "get").mockResolvedValue({ vapidPublicKey: "AQID", enabled: true })
    vi.spyOn(api, "post").mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("network down"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const toastError = vi.spyOn(toast, "error")
    const { result } = renderHook(() => usePushNotifications("ws_1"))
    await waitFor(() => expect(result.current.status).toBe("subscribed"))

    await act(() => result.current.unsubscribe())

    expect({ toasted: toastError.mock.calls, optedOut: result.current.optedOut }).toEqual({
      toasted: [["Failed to turn off push notifications"]],
      optedOut: false,
    })
  })
})

describe("getDeviceKey", () => {
  it("should derive the same key as the backend's deriveDeviceKey when given the shared test vector", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (device-key test vector)")

    expect(await getDeviceKey()).toBe("bce14e5cab2a4adb")
  })
})
