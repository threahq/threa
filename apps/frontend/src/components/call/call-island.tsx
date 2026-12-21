import { LoaderCircle, X } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useCallLaunch } from "./call-launch-context"
import { PreJoinGate } from "./pre-join-gate"

export const ISLAND_SURFACE = "bg-call-stage text-white shadow-lg ring-1 ring-white/10"

const ISLAND_WRAP = "pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center"

export function MobileCallJoining() {
  const { state, cancel } = useCallLaunch()
  const isError = state.status === "permission_error" || state.status === "join_error"

  return (
    <div className={ISLAND_WRAP} style={{ paddingTop: "env(safe-area-inset-top)" }}>
      {isError ? (
        <div
          className={cn(
            "pointer-events-auto mt-2 w-[min(20rem,calc(100vw-1.5rem))] rounded-surface px-4",
            ISLAND_SURFACE
          )}
        >
          <PreJoinGate onDark />
        </div>
      ) : (
        <div
          className={cn(
            "pointer-events-auto mt-1.5 flex items-center gap-2.5 rounded-surface py-2 pl-4 pr-2",
            ISLAND_SURFACE
          )}
          role="status"
        >
          <LoaderCircle className="h-4 w-4 animate-spin text-white/75" aria-hidden />
          <span className="text-sm font-medium">Joining…</span>
          <button
            type="button"
            aria-label="Cancel joining"
            onClick={cancel}
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  )
}
