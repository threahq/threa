import type { usePushNotifications } from "./use-push-notifications"

export type PushDeviceState = "unsupported" | "blocked" | "off" | "on" | "subscribing" | "server-off" | "error"

export function resolvePushDeviceState(push: ReturnType<typeof usePushNotifications>): PushDeviceState {
  if (push.permission === "unsupported") return "unsupported"
  if (push.permission === "denied") return "blocked"
  if (push.permission === "default") return "off"
  if (push.isSubscribed) return "on"
  if (push.optedOut) return "off"
  if (push.pushDisabledOnServer) return "server-off"
  if (push.status === "error") return "error"
  return "subscribing"
}
