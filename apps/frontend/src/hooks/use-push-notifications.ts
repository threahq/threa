import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { DEVICE_KEY_LENGTH } from "@threahq/types"
import { ApiError, api } from "@/api/client"
import { useAccountScopeOptional } from "@/auth/account-scope"
import { queryActiveWorkerReceiptVersion } from "@/lib/push-receipt-capability"

type PushPermission = NotificationPermission | "unsupported"

type SubscriptionStatus = "idle" | "subscribing" | "subscribed" | "error"

interface PushSubscriptionError {
  message: string
  code?: string
  status?: number
}

interface VapidConfig {
  vapidPublicKey: string | null
  enabled: boolean
}

interface UsePushNotificationsResult {
  permission: PushPermission
  isSubscribed: boolean
  status: SubscriptionStatus
  error: PushSubscriptionError | null
  optedOut: boolean
  pushDisabledOnServer: boolean
  requestPermission: () => Promise<void>
  unsubscribe: () => Promise<void>
  retry: () => Promise<void>
}

const SUBSCRIBE_TIMEOUT_MS = 15_000

const RESUBSCRIBE_THROTTLE_MS = 5 * 60_000

const LIVENESS_CHECK_INTERVAL_MS = 5 * 60_000

class SubscribeTimeoutError extends Error {
  constructor() {
    super("Timed out while subscribing to push notifications")
    this.name = "SubscribeTimeoutError"
  }
}

function toSubscriptionError(err: unknown): PushSubscriptionError {
  if (ApiError.isApiError(err)) {
    return { message: err.message, code: err.code, status: err.status }
  }
  if (err instanceof SubscribeTimeoutError) {
    return { message: err.message, code: "TIMEOUT" }
  }
  if (err instanceof DOMException) {
    return { message: err.message || err.name, code: err.name }
  }
  if (err instanceof Error) {
    return { message: err.message }
  }
  return { message: "Unknown error while subscribing to push notifications" }
}

export async function getDeviceKey(): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(navigator.userAgent)
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, DEVICE_KEY_LENGTH)
}

function arrayBuffersEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false
  const viewA = new Uint8Array(a)
  const viewB = new Uint8Array(b)
  for (let i = 0; i < viewA.length; i++) {
    if (viewA[i] !== viewB[i]) return false
  }
  return true
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/")
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

function pushOptOutKey(workspaceId: string, accountId: string | null): string {
  return accountId ? `threa:push-opted-out:${accountId}:${workspaceId}` : `threa:push-opted-out:${workspaceId}`
}

type SubscribeOutcome = { kind: "subscribed" } | { kind: "disabled-on-server" }

interface PushBinding {
  endpoint: string
  p256dh: string
  auth: string
}

function readPushBinding(subscription: PushSubscription | null): PushBinding | null {
  const keys = subscription?.toJSON().keys
  if (!subscription || !keys?.p256dh || !keys.auth) return null
  return { endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth }
}

function sameBinding(a: PushBinding, b: PushBinding | null): boolean {
  return b !== null && a.endpoint === b.endpoint && a.p256dh === b.p256dh && a.auth === b.auth
}

async function runSubscribeFlow(
  workspaceId: string,
  registration: ServiceWorkerRegistration,
  vapidCacheRef: React.RefObject<{ workspaceId: string; config: VapidConfig } | null>,
  signal: AbortSignal,
  attempt: { binding: PushBinding | null }
): Promise<SubscribeOutcome> {
  let vapidPublicKey: string | null
  let enabled: boolean
  if (vapidCacheRef.current?.workspaceId === workspaceId) {
    ;({ vapidPublicKey, enabled } = vapidCacheRef.current.config)
  } else {
    const config = await api.get<VapidConfig>(`/api/workspaces/${workspaceId}/push/vapid-key`, { signal })
    vapidCacheRef.current = { workspaceId, config }
    ;({ vapidPublicKey, enabled } = config)
  }

  if (!enabled || !vapidPublicKey) {
    return { kind: "disabled-on-server" }
  }

  const expectedKey = urlBase64ToUint8Array(vapidPublicKey).buffer as ArrayBuffer
  let existing = await registration.pushManager.getSubscription()
  let staleSubscription: PushSubscription | null = null
  if (existing) {
    const existingKey = existing.options.applicationServerKey
    if (!existingKey || !arrayBuffersEqual(existingKey, expectedKey)) {
      staleSubscription = existing
      existing = null
    }
  }
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: expectedKey,
    }))
  const binding = readPushBinding(subscription)
  attempt.binding = binding

  if (staleSubscription && subscription.endpoint !== staleSubscription.endpoint) {
    staleSubscription.unsubscribe().catch(() => {})
  }

  if (!binding) {
    throw new Error("Browser returned a push subscription without encryption keys")
  }

  const deviceKey = await getDeviceKey()
  const receiptVersion = await queryActiveWorkerReceiptVersion(registration)

  await api.post(
    `/api/workspaces/${workspaceId}/push/subscribe`,
    {
      endpoint: binding.endpoint,
      p256dh: binding.p256dh,
      auth: binding.auth,
      deviceKey,
      userAgent: navigator.userAgent,
      ...(receiptVersion !== null ? { receiptVersion } : {}),
    },
    { signal }
  )

  return { kind: "subscribed" }
}

export function usePushNotifications(workspaceId: string | undefined): UsePushNotificationsResult {
  const [permission, setPermission] = useState<PushPermission>(() => {
    if (typeof window === "undefined" || !("Notification" in window)) return "unsupported"
    return Notification.permission
  })
  const accountId = useAccountScopeOptional()?.activeWorkosUserId ?? null
  const [isSubscribed, setIsSubscribed] = useState(false)
  const [optedOut, setOptedOut] = useState(() =>
    workspaceId ? localStorage.getItem(pushOptOutKey(workspaceId, accountId)) === "1" : false
  )
  const [pushDisabledOnServer, setPushDisabledOnServer] = useState(false)
  const [status, setStatus] = useState<SubscriptionStatus>("idle")
  const [error, setError] = useState<PushSubscriptionError | null>(null)
  const vapidCacheRef = useRef<{ workspaceId: string; config: VapidConfig } | null>(null)
  const subscribeGenRef = useRef(0)
  const currentAbortRef = useRef<AbortController | null>(null)
  const lastSubscribeAtRef = useRef(0)
  const confirmedBindingRef = useRef<{ workspaceId: string; binding: PushBinding } | null>(null)

  useEffect(() => {
    setOptedOut(workspaceId ? localStorage.getItem(pushOptOutKey(workspaceId, accountId)) === "1" : false)
  }, [workspaceId, accountId])

  useEffect(() => () => currentAbortRef.current?.abort(), [])

  const subscribe = useCallback(async () => {
    if (!workspaceId) return

    const gen = ++subscribeGenRef.current
    const isLatest = () => subscribeGenRef.current === gen
    currentAbortRef.current?.abort()
    const controller = new AbortController()
    currentAbortRef.current = controller

    setStatus("subscribing")
    setError(null)

    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const attempt: { binding: PushBinding | null } = { binding: null }
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new SubscribeTimeoutError()), SUBSCRIBE_TIMEOUT_MS)
    })

    try {
      const result = await Promise.race([
        (async () => {
          if (!("serviceWorker" in navigator)) {
            throw new Error("Service workers are not available in this browser")
          }
          const registration = await navigator.serviceWorker.ready
          const existing = await registration.pushManager.getSubscription()
          attempt.binding = readPushBinding(existing)
          if (existing && isLatest()) setIsSubscribed(true)
          return runSubscribeFlow(workspaceId, registration, vapidCacheRef, controller.signal, attempt)
        })(),
        timeoutPromise,
      ])

      if (!isLatest()) return

      lastSubscribeAtRef.current = Date.now()

      if (result.kind === "disabled-on-server") {
        confirmedBindingRef.current = null
        setIsSubscribed(false)
        setPushDisabledOnServer(true)
        setStatus("idle")
        return
      }

      confirmedBindingRef.current = attempt.binding ? { workspaceId, binding: attempt.binding } : null
      setPushDisabledOnServer(false)
      setIsSubscribed(true)
      setStatus("subscribed")
    } catch (err) {
      if (controller.signal.aborted || !isLatest()) return
      if (err instanceof SubscribeTimeoutError) {
        controller.abort()
      }
      console.error("[Push] Failed to subscribe:", err)
      const confirmed = confirmedBindingRef.current
      if (confirmed?.workspaceId === workspaceId && sameBinding(confirmed.binding, attempt.binding)) {
        setStatus("subscribed")
        return
      }
      confirmedBindingRef.current = null
      setIsSubscribed(false)
      setError(toSubscriptionError(err))
      setStatus("error")
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      if (currentAbortRef.current === controller) currentAbortRef.current = null
    }
  }, [workspaceId])

  useEffect(() => {
    if (permission !== "granted" || !workspaceId) {
      confirmedBindingRef.current = null
      setIsSubscribed(false)
      setStatus("idle")
      setError(null)
    }
  }, [permission, workspaceId])

  useEffect(() => {
    if (permission !== "granted" || !workspaceId || optedOut) return

    void subscribe()

    const handleSubscriptionChange = () => {
      void subscribe()
    }

    const resubscribeThrottled = () => {
      if (Date.now() - lastSubscribeAtRef.current < RESUBSCRIBE_THROTTLE_MS) return
      void subscribe()
    }
    const handleVisible = () => {
      if (document.visibilityState !== "visible") return
      resubscribeThrottled()
    }
    const livenessTimer = setInterval(() => {
      void (async () => {
        try {
          const registration = await navigator.serviceWorker?.ready
          const existing = await registration?.pushManager.getSubscription()
          if (!existing) void subscribe()
        } catch {}
      })()
    }, LIVENESS_CHECK_INTERVAL_MS)

    window.addEventListener("pushsubscriptionchanged", handleSubscriptionChange)
    document.addEventListener("visibilitychange", handleVisible)
    window.addEventListener("online", resubscribeThrottled)
    return () => {
      clearInterval(livenessTimer)
      window.removeEventListener("pushsubscriptionchanged", handleSubscriptionChange)
      document.removeEventListener("visibilitychange", handleVisible)
      window.removeEventListener("online", resubscribeThrottled)
    }
  }, [permission, workspaceId, subscribe, optedOut])

  const unsubscribe = useCallback(async () => {
    if (!workspaceId) return

    try {
      const registration = await navigator.serviceWorker?.ready
      if (!registration) return

      const subscription = await registration.pushManager.getSubscription()
      if (subscription) {
        await api.post(`/api/workspaces/${workspaceId}/push/unsubscribe`, {
          endpoint: subscription.endpoint,
        })
      }

      confirmedBindingRef.current = null
      setIsSubscribed(false)
      setStatus("idle")
      setError(null)

      setOptedOut(true)
      localStorage.setItem(pushOptOutKey(workspaceId, accountId), "1")
    } catch (err) {
      console.error("[Push] Failed to unsubscribe:", err)
      toast.error("Failed to turn off push notifications")
    }
  }, [workspaceId, accountId])

  const requestPermission = useCallback(async () => {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      setPermission("unsupported")
      return
    }

    try {
      if (workspaceId) {
        setOptedOut(false)
        localStorage.removeItem(pushOptOutKey(workspaceId, accountId))
      }

      const result = await Notification.requestPermission()
      setPermission(result)

      if (result === "granted") {
        await subscribe()
      }
    } catch (err) {
      console.error("[Push] Failed to request permission:", err)
      setError(toSubscriptionError(err))
      setStatus("error")
    }
  }, [subscribe, workspaceId, accountId])

  const retry = useCallback(async () => {
    if (!workspaceId) return
    vapidCacheRef.current = null
    setPushDisabledOnServer(false)
    await subscribe()
  }, [subscribe, workspaceId])

  return {
    permission,
    isSubscribed,
    status,
    error,
    optedOut,
    pushDisabledOnServer,
    requestPermission,
    unsubscribe,
    retry,
  }
}
