import { useEffect } from "react"
import { Navigate, useLocation } from "react-router-dom"
import { useAuth } from "@/auth"
import { BackofficeShell } from "@/components/layout/backoffice-shell"

export function ProtectedRoute() {
  const { user, loading, login } = useAuth()
  const location = useLocation()

  useEffect(() => {
    if (!loading && !user) {
      login(location.pathname + location.search)
    }
  }, [loading, user, login, location.pathname, location.search])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading backoffice…
      </div>
    )
  }

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Redirecting to sign in…
      </div>
    )
  }

  if (!user.isPlatformAdmin) {
    return <Navigate to="/not-authorized" replace />
  }

  return <BackofficeShell />
}
