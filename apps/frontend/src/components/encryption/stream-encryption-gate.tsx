import { LoaderCircle, Lock, LockOpen, ShieldPlus } from "@/components/icons"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useE2eUnlockOptional } from "./e2e-unlock-provider"
import { useRevealReady } from "@/contexts"

export function StreamEncryptionGate({
  workspaceId,
  encrypted,
  children,
}: {
  workspaceId: string
  encrypted: boolean
  children: ReactNode
}) {
  const unlock = useE2eUnlockOptional()
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  useRevealReady(encrypted && !!unlock && !!userId && session.status !== "unknown" && session.status !== "unlocked")

  if (!encrypted || !unlock) return <>{children}</>

  if (!userId || session.status === "unknown") {
    return (
      <div className="flex h-full items-center justify-center">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Checking encryption" />
      </div>
    )
  }

  if (session.status === "unlocked") return <>{children}</>

  if (session.status === "no-key") {
    return <GatePanel kind="setup" onAction={() => unlock.openSetup()} />
  }
  return <GatePanel kind="unlock" pending={session.status === "unlocking"} onAction={() => unlock.openUnlock()} />
}

function GatePanel({ kind, pending, onAction }: { kind: "setup" | "unlock"; pending?: boolean; onAction: () => void }) {
  const isSetup = kind === "setup"
  let buttonLabel = "Set up encryption"
  if (!isSetup) buttonLabel = pending ? "Unlocking…" : "Unlock"
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
        {isSetup ? (
          <ShieldPlus className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        ) : (
          <Lock className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        )}
      </div>
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{isSetup ? "Set up encryption" : "This scratchpad is encrypted"}</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          {isSetup
            ? "Create your encryption key to read and write in encrypted scratchpads."
            : "Unlock with your passphrase to read and write messages. Your messages stay encrypted on the server."}
        </p>
      </div>
      <Button size="lg" onClick={onAction} disabled={pending} className="gap-1.5">
        {isSetup ? (
          <ShieldPlus className="h-4 w-4" aria-hidden="true" />
        ) : (
          <LockOpen className="h-4 w-4" aria-hidden="true" />
        )}
        {buttonLabel}
      </Button>
    </div>
  )
}
