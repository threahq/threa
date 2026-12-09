import { useEffect } from "react"
import { accountsApi } from "@/api"
import { ApiError } from "@/api/client"
import { useAccountScope } from "@/auth/account-scope"
import { useAuth } from "@/auth"
import { setNotificationIntent, subscribeNotificationIntent, takeNotificationIntent } from "@/lib/notification-intent"

export function useNotificationAccountSwitch(workspaceId: string): void {
  const { switchAccount, activeWorkosUserId } = useAccountScope()
  const { login } = useAuth()

  useEffect(() => {
    let disposed = false
    let unsettledIntent: string | null = null

    const attempt = () => {
      const intentUserId = takeNotificationIntent(workspaceId)
      if (!intentUserId || intentUserId === activeWorkosUserId) return
      unsettledIntent = intentUserId

      void (async () => {
        try {
          const { ownerUserId } = await accountsApi.resolveIdentity(intentUserId, workspaceId)
          if (disposed) return
          unsettledIntent = null
          if (ownerUserId === activeWorkosUserId) return
          await switchAccount(ownerUserId, { landing: "keep-location" })
        } catch (e) {
          if (disposed) return
          unsettledIntent = null
          if (ApiError.isApiError(e) && e.code === "ACCOUNT_NOT_SIGNED_IN") {
            login(`/w/${workspaceId}`)
          }
        }
      })()
    }

    attempt()
    const unsubscribe = subscribeNotificationIntent(attempt)
    return () => {
      disposed = true
      unsubscribe()
      if (unsettledIntent) setNotificationIntent(workspaceId, unsettledIntent)
    }
  }, [workspaceId, activeWorkosUserId, switchAccount, login])
}
