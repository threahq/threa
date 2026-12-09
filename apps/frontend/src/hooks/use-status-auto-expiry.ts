import { useEffect } from "react"
import { resolveActiveStatus, type UserStatusFields } from "@threahq/types"
import { useClearStatus } from "./use-workspaces"

const MAX_TIMEOUT_MS = 2_147_483_647

export function useStatusAutoExpiry(workspaceId: string, currentUser: Partial<UserStatusFields> | null): void {
  const clearStatus = useClearStatus(workspaceId)
  const { mutate } = clearStatus

  const active = currentUser
    ? resolveActiveStatus({
        statusEmoji: currentUser.statusEmoji ?? null,
        statusText: currentUser.statusText ?? null,
        statusExpiresAt: currentUser.statusExpiresAt ?? null,
      })
    : null
  const expiresAt = active?.expiresAt ?? null

  useEffect(() => {
    if (!expiresAt) return
    const delay = new Date(expiresAt).getTime() - Date.now()
    if (delay <= 0 || delay > MAX_TIMEOUT_MS) return
    const timer = setTimeout(() => mutate(undefined, { onError: () => {} }), delay)
    return () => clearTimeout(timer)
  }, [expiresAt, mutate])
}
