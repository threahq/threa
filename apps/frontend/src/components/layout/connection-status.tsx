import { useEffect, useState, useSyncExternalStore } from "react"
import { useStorageReconnecting } from "@/auth/account-scope"
import { useCoordinatedLoading, useRetrySocketConnection, useSocketStatus } from "@/contexts"
import { Button } from "@/components/ui/button"
import { usePageActivity } from "@/hooks/use-page-activity"
import { WifiOff, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"

const UNSTABLE_STATE_DELAY_MS = 3000

export function useIsOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb)
      window.addEventListener("offline", cb)
      return () => {
        window.removeEventListener("online", cb)
        window.removeEventListener("offline", cb)
      }
    },
    () => navigator.onLine
  )
}

type ConnectionState = "connected" | "connecting" | "offline" | "reconnecting" | "disconnected" | "storage"

export function useConnectionState(): ConnectionState {
  const socketStatus = useSocketStatus()
  const isOnline = useIsOnline()
  const storageReconnecting = useStorageReconnecting()

  const socketStable = socketStatus === "connected" || socketStatus === "connecting"
  if (socketStable && storageReconnecting) return "storage"
  if (socketStatus === "connected") return "connected"
  if (socketStatus === "connecting") return "connecting"
  if (!isOnline) return "offline"
  if (socketStatus === "reconnecting") return "reconnecting"
  return "disconnected"
}

function useUnstableConnectionVisible(state: ConnectionState): boolean {
  const isStable = state === "connected" || state === "connecting"
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (isStable) {
      setVisible(false)
      return
    }
    const id = window.setTimeout(() => setVisible(true), UNSTABLE_STATE_DELAY_MS)
    return () => window.clearTimeout(id)
  }, [isStable])
  return !isStable && visible
}

export function ConnectionStatus() {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const state = useConnectionState()
  const showPill = useUnstableConnectionVisible(state)
  const pageActivity = usePageActivity()
  const retryConnection = useRetrySocketConnection()
  const unreachable = state === "reconnecting" || state === "disconnected"

  if (!pageActivity.isVisible || !showPill || (phase !== "ready" && !(phase === "skeleton" && unreachable))) {
    return null
  }

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 flex justify-center px-2 pt-2",
        unreachable ? "z-50" : "z-20"
      )}
    >
      <div
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-3 py-1",
          "text-[11px] font-medium tracking-wide",
          "shadow-sm backdrop-blur-md",
          "animate-in fade-in slide-in-from-top-2 duration-200",
          state === "offline" && "bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500/20",
          (state === "reconnecting" || state === "storage") && "bg-muted/80 text-muted-foreground ring-1 ring-border",
          state === "disconnected" && "bg-background text-foreground ring-1 ring-destructive/40"
        )}
      >
        {state === "reconnecting" || state === "storage" ? (
          <Loader2 aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />
        ) : (
          <WifiOff
            aria-hidden="true"
            className={cn("h-3 w-3 shrink-0", state === "disconnected" && "text-destructive")}
          />
        )}
        <span role="status">
          {state === "offline" && "Offline"}
          {unreachable && "Can’t connect to this workspace."}
          {state === "reconnecting" && " Reconnecting…"}
          {state === "storage" && "Storage reconnecting"}
        </span>
        {state === "disconnected" && (
          <Button variant="ghost" size="sm" className="pointer-events-auto shrink-0" onClick={retryConnection}>
            Try again
          </Button>
        )}
      </div>
    </div>
  )
}
