import { useEffect } from "react"
import type { UserNotificationPauseFields } from "@threahq/types"
import { useResumeNotifications } from "./use-workspaces"

const MAX_TIMEOUT_MS = 2_147_483_647

export function useNotificationPauseAutoExpiry(
  workspaceId: string,
  currentUser: Partial<UserNotificationPauseFields> | null
): void {
  const resume = useResumeNotifications(workspaceId)
  const { mutate } = resume

  const pausedUntil =
    currentUser && !currentUser.notificationsPausedIndefinitely ? (currentUser.notificationsPausedUntil ?? null) : null

  useEffect(() => {
    if (!pausedUntil) return
    const delay = new Date(pausedUntil).getTime() - Date.now()
    if (delay <= 0 || delay > MAX_TIMEOUT_MS) return
    const timer = setTimeout(() => mutate(undefined, { onError: () => {} }), delay)
    return () => clearTimeout(timer)
  }, [pausedUntil, mutate])
}
