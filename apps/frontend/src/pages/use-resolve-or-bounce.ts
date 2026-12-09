import { useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { accountsApi } from "@/api"
import { ApiError } from "@/api/client"
import { useAccountScope } from "@/auth/account-scope"
import { clearLastWorkspaceId, getLastWorkspaceId } from "@/lib/last-workspace"
import { useSyncStatus } from "@/sync/sync-status"

export function useResolveOrBounce(workspaceId: string, syncEngine: { lastWorkspaceError: unknown }): void {
  const navigate = useNavigate()
  const workspaceSyncStatus = useSyncStatus(`workspace:${workspaceId}`)
  const { switchAccount, activeWorkosUserId } = useAccountScope()
  const attemptedRef = useRef<string | null>(null)

  useEffect(() => {
    if (workspaceSyncStatus !== "error") return
    const err = syncEngine.lastWorkspaceError
    if (!err || !ApiError.isApiError(err) || (err.status !== 404 && err.status !== 403)) return
    if (attemptedRef.current === workspaceId) return
    attemptedRef.current = workspaceId

    const bounce = () => {
      if (activeWorkosUserId && getLastWorkspaceId(activeWorkosUserId) === workspaceId) {
        clearLastWorkspaceId(activeWorkosUserId)
      }
      navigate("/workspaces", { replace: true })
    }

    let ignore = false
    void (async () => {
      try {
        const { ownerUserId } = await accountsApi.resolve(workspaceId)
        if (ignore) return
        if (ownerUserId && ownerUserId !== activeWorkosUserId) {
          await switchAccount(ownerUserId, { landing: "keep-location" })
          return
        }
        bounce()
      } catch {
        if (!ignore) bounce()
      }
    })()
    return () => {
      ignore = true
    }
  }, [workspaceSyncStatus, syncEngine, navigate, workspaceId, switchAccount, activeWorkosUserId])
}
