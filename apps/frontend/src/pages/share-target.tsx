import { useEffect, useRef } from "react"
import { Navigate, useNavigate } from "react-router-dom"
import { useAuth } from "@/auth"
import { useWorkspaces } from "@/hooks"
import { readShareStash } from "@/lib/share-target-storage"
import { ThreaLogo } from "@/components/threa-logo"

export function ShareTargetPage() {
  const { user, activeWorkosUserId, loading: authLoading } = useAuth()
  const { workspaces, isLoading: workspacesLoading } = useWorkspaces()
  const navigate = useNavigate()
  const hasNavigated = useRef(false)

  useEffect(() => {
    if (authLoading || workspacesLoading || hasNavigated.current) return
    if (!user) return

    hasNavigated.current = true

    if (!workspaces?.length) {
      navigate("/workspaces", { replace: true })
      return
    }

    const workspaceId = workspaces[0].id
    let cancelled = false

    readShareStash(activeWorkosUserId).then((shareRead) => {
      if (cancelled) return
      navigate(`/w/${workspaceId}/share`, {
        replace: true,
        state: { shareRead },
      })
    })

    return () => {
      cancelled = true
    }
  }, [authLoading, workspacesLoading, user, activeWorkosUserId, workspaces, navigate])

  if (!authLoading && !user) {
    return <Navigate to={`/login?redirect=${encodeURIComponent("/share")}`} replace />
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-4">
        <ThreaLogo size="lg" className="animate-pulse" />
        <p className="text-muted-foreground text-sm">Loading...</p>
      </div>
    </div>
  )
}
