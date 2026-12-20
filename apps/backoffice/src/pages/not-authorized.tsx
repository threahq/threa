import { Button } from "@/components/ui/button"
import { useAuth } from "@/auth"

export function NotAuthorizedPage() {
  const { user, logout } = useAuth()

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="flex w-full max-w-md flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold leading-none tracking-tight">Not authorised</h1>
          <p className="text-sm text-muted-foreground">
            You're signed in, but your account doesn't have access to the Threa backoffice.
          </p>
        </div>
        {user ? (
          <p className="text-sm text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{user.email}</span>. Ask a platform admin to
            grant you access if you think this is a mistake.
          </p>
        ) : null}
        <div>
          <Button variant="outline" onClick={logout}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  )
}
