import { useEffect, useRef } from "react"
import { Navigate, useNavigate } from "react-router-dom"
import { useAuth } from "@/auth"
import { useWorkspaces } from "@/hooks"
import { ThreaLogo } from "@/components/threa-logo"

export function ShareTargetPage() {
  const { user, loading: authLoading } = useAuth()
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

    navigate(`/w/${workspaces[0].id}/share`, { replace: true })
  }, [authLoading, workspacesLoading, user, workspaces, navigate])

  if (!authLoading && !user) {
    return <Navigate to={`/login?redirect=${encodeURIComponent("/share")}`} replace />
  }

  return <ShareLoading />
}

export function ShareLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-4">
        <ThreaLogo size="lg" className="animate-pulse" />
        <p className="text-muted-foreground text-sm">Loading...</p>
      </div>
    </div>
  )
}
