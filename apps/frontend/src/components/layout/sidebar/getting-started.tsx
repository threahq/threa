import { memo, useCallback, useMemo } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { Bell, BotIcon, Camera, Check, UserPlus, X, ComposeIcon } from "@/components/icons"
import { useSettings, useSidebar, usePreferencesOptional } from "@/contexts"
import { usePushNotifications } from "@/hooks/use-push-notifications"
import { useMeetAriadne } from "@/hooks/use-meet-ariadne"
import { cn } from "@/lib/utils"
import { StreamTypes, WORKSPACE_ROLE_SLUGS, type Stream, type User } from "@threahq/types"

interface GettingStartedTask {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  done: boolean
  hint?: string
  onSelect: () => void
}

export function hasWrittenFirstNote(
  streams: Array<Pick<Stream, "id" | "type"> & { lastMessagePreview?: unknown }>,
  onboardingStreamId: string | null
): boolean {
  return streams.some((s) => {
    if (s.id === onboardingStreamId) return false
    return s.type === StreamTypes.SYSTEM ? s.lastMessagePreview != null : s.type === StreamTypes.SCRATCHPAD
  })
}

export interface UseGettingStartedOptions {
  workspaceId: string
  currentUser: User | null
  hasWrittenNote: boolean
  onboardingStreamId: string | null
  memberCount: number
  onCreateScratchpad: () => void | Promise<void>
}

export interface GettingStartedState {
  tasks: GettingStartedTask[]
  doneCount: number
  showCard: boolean
  canRestore: boolean
  dismiss: () => void
  restore: () => void
}

export function useGettingStarted({
  workspaceId,
  currentUser,
  hasWrittenNote,
  onboardingStreamId,
  memberCount,
  onCreateScratchpad,
}: UseGettingStartedOptions): GettingStartedState {
  const preferencesContext = usePreferencesOptional()
  const { openSettings } = useSettings()
  const { collapseOnMobile } = useSidebar()
  const navigate = useNavigate()
  const { permission, pushDisabledOnServer, isSubscribed, requestPermission } = usePushNotifications(workspaceId)

  const openProfileSettings = useCallback(() => {
    collapseOnMobile()
    openSettings("profile")
  }, [collapseOnMobile, openSettings])

  const startMeetAriadne = useMeetAriadne(workspaceId)
  const meetAriadne = useCallback(async () => {
    let streamId: string
    try {
      streamId = await startMeetAriadne()
    } catch {
      toast.error("Couldn't start the conversation with Ariadne")
      return
    }
    collapseOnMobile()
    navigate(`/w/${workspaceId}/s/${streamId}`)
  }, [workspaceId, startMeetAriadne, collapseOnMobile, navigate])

  const openInvites = useCallback(() => {
    collapseOnMobile()
    openSettings("members", "invites")
  }, [collapseOnMobile, openSettings])

  const dismiss = useCallback(() => {
    void preferencesContext?.updatePreference("gettingStartedDismissed", true)
  }, [preferencesContext])

  const restore = useCallback(() => {
    void preferencesContext?.updatePreference("gettingStartedDismissed", false)
  }, [preferencesContext])

  const preferences = preferencesContext?.preferences
  return useMemo(() => {
    const tasks: GettingStartedTask[] = []

    if (currentUser) {
      if (permission !== "unsupported" && !pushDisabledOnServer) {
        tasks.push({
          id: "notifications",
          label: "Turn on notifications",
          icon: Bell,
          done: isSubscribed,
          hint:
            permission === "denied" ? "Blocked by the browser — allow notifications for this site first" : undefined,
          onSelect: () => void requestPermission(),
        })
      }

      tasks.push({
        id: "avatar",
        label: "Add a profile photo",
        icon: Camera,
        done: currentUser.avatarUrl != null,
        onSelect: openProfileSettings,
      })

      tasks.push({
        id: "first-note",
        label: "Write your first note",
        icon: ComposeIcon,
        done: hasWrittenNote,
        onSelect: () => void onCreateScratchpad(),
      })

      tasks.push({
        id: "meet-ariadne",
        label: "Meet Ariadne",
        icon: BotIcon,
        done: onboardingStreamId != null,
        onSelect: () => void meetAriadne(),
      })

      const canInvite =
        currentUser.role === WORKSPACE_ROLE_SLUGS.OWNER || currentUser.role === WORKSPACE_ROLE_SLUGS.ADMIN
      if (canInvite) {
        tasks.push({
          id: "invite",
          label: "Invite your team",
          icon: UserPlus,
          done: memberCount > 1,
          onSelect: openInvites,
        })
      }
    }

    const doneCount = tasks.filter((task) => task.done).length
    const allDone = tasks.length === 0 || doneCount === tasks.length
    const hydrated = Boolean(currentUser && preferences)
    const dismissed = preferences?.gettingStartedDismissed ?? false

    return {
      tasks,
      doneCount,
      showCard: hydrated && !dismissed && !allDone,
      canRestore: hydrated && dismissed && !allDone,
      dismiss,
      restore,
    }
  }, [
    currentUser,
    permission,
    pushDisabledOnServer,
    isSubscribed,
    requestPermission,
    openProfileSettings,
    hasWrittenNote,
    onCreateScratchpad,
    onboardingStreamId,
    meetAriadne,
    memberCount,
    openInvites,
    preferences,
    dismiss,
    restore,
  ])
}

export const GettingStarted = memo(function GettingStarted({ state }: { state: GettingStartedState }) {
  if (!state.showCard) return null
  const { tasks, doneCount, dismiss } = state

  return (
    <div className="mb-2 border-b border-border pb-2">
      <div className="flex items-center justify-between pb-0.5 pl-2 pr-0.5">
        <p className="text-xs font-medium text-muted-foreground">
          Getting started{" "}
          <span className="ml-1 tabular-nums">
            {doneCount}/{tasks.length}
          </span>
        </p>
        <button
          type="button"
          aria-label="Dismiss getting started"
          onClick={dismiss}
          className="rounded-control p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <ul className="flex flex-col">
        {tasks.map((task) => (
          <li key={task.id}>
            {task.done ? (
              <div className="flex items-center gap-2 rounded-control px-2 py-1.5 text-sm text-muted-foreground">
                <Check aria-label="Done" className="h-4 w-4 shrink-0 text-green-600" />
                <span className="truncate line-through">{task.label}</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={task.onSelect}
                className={cn(
                  "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm",
                  "transition-colors hover:bg-muted"
                )}
              >
                <task.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{task.label}</span>
                  {task.hint && <span className="block text-xs text-muted-foreground">{task.hint}</span>}
                </span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
})
