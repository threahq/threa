import { useState } from "react"
import { Link, Navigate, useNavigate } from "react-router-dom"
import { useAuth } from "@/auth"
import { useWorkspaces, useCreateWorkspace, useAcceptInvitation, useRegions } from "@/hooks"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ThreaLogo } from "@/components/threa-logo"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { LogoutScopeDialog, useLogout } from "@/components/account-switcher"
import { ApiError, isPermanentApiError } from "@/api/client"
import { formatRegion } from "@/lib/regions"
import { INVITATION_ERROR_CODES, isInvitationErrorCode, type InvitationErrorCode } from "@/api/invitations"
import { usePreloadImages } from "@/hooks/use-preload-images"
import { workspaceIconUrls } from "@/lib/workspace-icons"
import { workspaceIconTileFor } from "@threahq/types"
import { RULED_ROWS } from "@/components/ui/ruled-rows"

const ROW_ICON_SIZE = 20

const ACCEPT_INVITATION_ERRORS: Record<InvitationErrorCode, string> = {
  [INVITATION_ERROR_CODES.REVOKED]: "This invitation was revoked.",
  [INVITATION_ERROR_CODES.EXPIRED]: "This invitation has expired.",
  [INVITATION_ERROR_CODES.EXHAUSTED]: "This invite link has reached its join limit.",
  [INVITATION_ERROR_CODES.CLAIM_LIMIT]: "This link has too many pending join requests. Try again in a little while.",
  [INVITATION_ERROR_CODES.EMAIL_MISMATCH]: "Sign in with the email address that received this invitation.",
  [INVITATION_ERROR_CODES.NOT_FOUND]: "This invitation is no longer available.",
  [INVITATION_ERROR_CODES.ALREADY_CLAIMED]: "This invite link has already been used.",
  [INVITATION_ERROR_CODES.ROLLOUT_UNAVAILABLE]: "Invitations are temporarily unavailable. Try again in a minute.",
  [INVITATION_ERROR_CODES.PREDATES_REMOVAL]:
    "This invitation was sent before you left the workspace. Ask an admin for a new one.",
}

function getAcceptInvitationErrorMessage(error: unknown): string {
  if (ApiError.isApiError(error)) {
    return isInvitationErrorCode(error.code)
      ? ACCEPT_INVITATION_ERRORS[error.code]
      : ACCEPT_INVITATION_ERRORS[INVITATION_ERROR_CODES.ROLLOUT_UNAVAILABLE]
  }
  if (error instanceof Error) return error.message
  return "Failed to accept invitation."
}

function getWorkspaceLoadMessage(error: unknown, isPaused: boolean): string {
  if (isPaused) return "You’re offline. We’ll try again when you reconnect."
  if (isPermanentApiError(error)) return error.message
  return "Threa may be temporarily unavailable."
}

function getCreateWorkspaceErrorMessage(error: unknown): string | null {
  if (!error) return null
  if (ApiError.isApiError(error) && error.status === 403 && error.code === "WORKSPACE_CREATION_INVITE_REQUIRED") {
    return "Workspace creation requires a dedicated workspace invite."
  }
  if (error instanceof Error) {
    return error.message
  }
  return "Failed to create workspace"
}

export function WorkspaceSelectPage() {
  const { user, loading: authLoading } = useAuth()
  const {
    workspaces,
    cachedWorkspaces,
    pendingInvitations,
    canCreateWorkspace,
    isLoading: workspacesLoading,
    error,
    errorUpdatedAt,
    isFetching,
    isPaused,
    refetch,
  } = useWorkspaces()
  const logout = useLogout()
  const cacheResolved = cachedWorkspaces !== undefined
  const displayWorkspaces = workspaces ?? cachedWorkspaces
  const { data: regions } = useRegions()
  const createWorkspace = useCreateWorkspace()
  const acceptInvitation = useAcceptInvitation()
  const navigate = useNavigate()
  const [newWorkspaceName, setNewWorkspaceName] = useState("")
  const [selectedRegion, setSelectedRegion] = useState<string | undefined>()
  const [acceptingId, setAcceptingId] = useState<string | null>(null)
  const [acceptError, setAcceptError] = useState<string | null>(null)
  const createWorkspaceErrorMessage = getCreateWorkspaceErrorMessage(createWorkspace.error)
  const showRegionPicker = regions && regions.length > 1
  const iconsReady = usePreloadImages(
    workspaceIconUrls(
      [
        ...pendingInvitations.map((invitation) => ({
          workspaceId: invitation.workspaceId,
          iconKey: invitation.workspaceIconKey,
        })),
        ...(displayWorkspaces ?? []).map((workspace) => ({ workspaceId: workspace.id, iconKey: workspace.iconKey })),
      ],
      [workspaceIconTileFor(ROW_ICON_SIZE)]
    )
  )
  const loadingScreen = (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-4">
        <ThreaLogo size="lg" />
        <p className="text-muted-foreground text-sm">Loading...</p>
      </div>
    </div>
  )

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = newWorkspaceName.trim()
    if (!name) return

    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    const workspace = await createWorkspace.mutateAsync({ name, slug, region: selectedRegion })
    navigate(`/w/${workspace.id}`)
  }

  const handleAcceptInvitation = (invitationId: string) => {
    setAcceptingId(invitationId)
    setAcceptError(null)
    acceptInvitation.mutate(invitationId, {
      onSuccess: ({ workspaceId }) => {
        navigate(`/w/${workspaceId}/setup`, { replace: true })
      },
      onError: (error) => {
        setAcceptingId(null)
        setAcceptError(getAcceptInvitationErrorMessage(error))
      },
    })
  }

  if (!authLoading && !user) {
    return <Navigate to="/login" replace />
  }

  const loadInterrupted = !displayWorkspaces?.length && (error || isPaused || (workspacesLoading && errorUpdatedAt > 0))
  if (!displayWorkspaces?.length && (authLoading || !loadInterrupted)) {
    if (workspaces === undefined && !cacheResolved && workspacesLoading && !authLoading) {
      return null
    }
    if (authLoading || workspacesLoading) return loadingScreen
  }

  if (loadInterrupted) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex flex-col items-center gap-4 px-4 text-center">
          <div role="status">
            <p className="font-medium">We couldn’t load your workspaces.</p>
            <p className="mt-2 text-sm text-muted-foreground">{getWorkspaceLoadMessage(error, isPaused)}</p>
          </div>
          {!isPaused && (
            <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
              {isFetching ? "Trying again…" : "Try again"}
            </Button>
          )}
          <Button variant="ghost" onClick={logout}>
            Log out
          </Button>
        </div>
        <LogoutScopeDialog />
      </div>
    )
  }

  if (workspaces?.length === 1 && pendingInvitations.length === 0 && !acceptingId) {
    return <Navigate to={`/w/${workspaces[0].id}`} replace />
  }

  if (!iconsReady) return cachedWorkspaces?.length ? null : loadingScreen

  const hasNothingToJoin = !displayWorkspaces?.length && pendingInvitations.length === 0

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-8">
        <ThreaLogo size="lg" />
        <div className="text-center">
          <h1 className="text-xl font-medium">Welcome, {user?.name || "User"}</h1>
          {hasNothingToJoin && !canCreateWorkspace ? (
            <p className="mt-1 max-w-64 text-muted-foreground text-sm">
              {user?.email ?? "This account"} isn&apos;t a member of any workspace. Ask a workspace admin for an invite,
              or log out and sign in with another account.
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground text-sm">Select a workspace to continue</p>
          )}
        </div>

        {pendingInvitations.length > 0 && (
          <div className="flex flex-col gap-2 w-64">
            <p className="text-sm font-medium text-muted-foreground">Pending invitations</p>
            <div className={RULED_ROWS}>
              {pendingInvitations.map((invitation) => (
                <div key={invitation.id} className="flex items-center justify-between py-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <WorkspaceIcon
                      workspaceId={invitation.workspaceId}
                      iconKey={invitation.workspaceIconKey}
                      size={ROW_ICON_SIZE}
                    />
                    <span className="truncate text-sm">{invitation.workspaceName}</span>
                  </span>
                  <Button
                    variant="default"
                    onClick={() => handleAcceptInvitation(invitation.id)}
                    disabled={acceptingId === invitation.id}
                  >
                    {acceptingId === invitation.id ? "Accepting..." : "Accept"}
                  </Button>
                </div>
              ))}
            </div>
            {acceptError && <p className="text-sm text-destructive">{acceptError}</p>}
          </div>
        )}

        {displayWorkspaces && displayWorkspaces.length > 0 && (
          <div className="flex w-64 flex-col gap-2">
            {displayWorkspaces.map((workspace) => (
              <Button
                size="lg"
                key={workspace.id}
                asChild
                variant="outline"
                className="w-full justify-start [&_svg]:size-5"
              >
                <Link to={`/w/${workspace.id}`}>
                  <WorkspaceIcon workspaceId={workspace.id} iconKey={workspace.iconKey} size={ROW_ICON_SIZE} />
                  <span className="truncate">{workspace.name}</span>
                </Link>
              </Button>
            ))}
          </div>
        )}

        {canCreateWorkspace && (
          <form onSubmit={handleCreateWorkspace} className="flex flex-col gap-3 w-64">
            <Input
              type="text"
              placeholder="New workspace name"
              value={newWorkspaceName}
              onChange={(e) => setNewWorkspaceName(e.target.value)}
              disabled={createWorkspace.isPending}
            />
            {showRegionPicker && (
              <Select value={selectedRegion} onValueChange={setSelectedRegion} disabled={createWorkspace.isPending}>
                <SelectTrigger>
                  <SelectValue placeholder="Select region" />
                </SelectTrigger>
                <SelectContent>
                  {regions.map((region) => (
                    <SelectItem key={region} value={region}>
                      {formatRegion(region)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button size="lg" type="submit" disabled={!newWorkspaceName.trim() || createWorkspace.isPending}>
              {createWorkspace.isPending ? "Creating..." : "Create Workspace"}
            </Button>
            {createWorkspaceErrorMessage && <p className="text-sm text-destructive">{createWorkspaceErrorMessage}</p>}
          </form>
        )}

        <Button variant="ghost" onClick={logout}>
          Log out
        </Button>
      </div>
      <LogoutScopeDialog />
    </div>
  )
}
