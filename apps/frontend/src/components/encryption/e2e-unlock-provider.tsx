import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { loadE2eKeyForUser } from "@/stores/e2e-session-store"
import { EncryptionSetupModal } from "./encryption-setup-modal"
import { EncryptionUnlockModal } from "./encryption-unlock-modal"

export interface E2eUnlockContextValue {
  openUnlock: (opts?: { onUnlocked?: () => void }) => void
  openSetup: (opts?: { onComplete?: () => void }) => void
}

const E2eUnlockContext = createContext<E2eUnlockContextValue | null>(null)

export function useE2eUnlock(): E2eUnlockContextValue {
  const ctx = useContext(E2eUnlockContext)
  if (!ctx) throw new Error("useE2eUnlock must be used within an E2eUnlockProvider")
  return ctx
}

export function useE2eUnlockOptional(): E2eUnlockContextValue | null {
  return useContext(E2eUnlockContext)
}

export function E2eUnlockProvider({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const userId = useWorkspaceUserId(workspaceId)
  const [unlockOpen, setUnlockOpen] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const onUnlockedRef = useRef<(() => void) | null>(null)
  const onSetupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (userId) void loadE2eKeyForUser(workspaceId, userId)
  }, [workspaceId, userId])

  const openUnlock = useCallback<E2eUnlockContextValue["openUnlock"]>((opts) => {
    onUnlockedRef.current = opts?.onUnlocked ?? null
    setUnlockOpen(true)
  }, [])

  const openSetup = useCallback<E2eUnlockContextValue["openSetup"]>((opts) => {
    onSetupRef.current = opts?.onComplete ?? null
    setSetupOpen(true)
  }, [])

  const value = useMemo<E2eUnlockContextValue>(() => ({ openUnlock, openSetup }), [openUnlock, openSetup])

  return (
    <E2eUnlockContext.Provider value={value}>
      {children}
      {userId && (
        <>
          <EncryptionUnlockModal
            open={unlockOpen}
            workspaceId={workspaceId}
            userId={userId}
            onOpenChange={setUnlockOpen}
            onUnlocked={() => onUnlockedRef.current?.()}
          />
          <EncryptionSetupModal
            open={setupOpen}
            workspaceId={workspaceId}
            userId={userId}
            onOpenChange={setSetupOpen}
            onSetupComplete={() => onSetupRef.current?.()}
          />
        </>
      )}
    </E2eUnlockContext.Provider>
  )
}
