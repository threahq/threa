import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { getE2eSessionState, loadE2eKeyForUser } from "@/stores/e2e-session-store"
import { PassphraseSetupModal } from "./passphrase-setup-modal"
import { PassphraseUnlockModal } from "./passphrase-unlock-modal"
import { PinUnlockModal } from "./pin-unlock-modal"
import { BiometricUnlockModal } from "./biometric-unlock-modal"

interface OpenUnlockOptions {
  defaultTrustDevice?: boolean
  onUnlocked?: () => void
}

interface OpenSetupOptions {
  defaultTrustDevice?: boolean
  onComplete?: () => void
}

export interface E2eUnlockContextValue {
  openUnlock: (opts?: OpenUnlockOptions) => void
  openSetup: (opts?: OpenSetupOptions) => void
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
  const [pinUnlockOpen, setPinUnlockOpen] = useState(false)
  const [biometricUnlockOpen, setBiometricUnlockOpen] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const [unlockDefaultTrust, setUnlockDefaultTrust] = useState(true)
  const [setupDefaultTrust, setSetupDefaultTrust] = useState(true)
  const onUnlockedRef = useRef<(() => void) | null>(null)
  const onSetupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (userId) void loadE2eKeyForUser(workspaceId, userId)
  }, [workspaceId, userId])

  const openUnlock = useCallback(
    (opts?: OpenUnlockOptions) => {
      setUnlockDefaultTrust(opts?.defaultTrustDevice ?? true)
      onUnlockedRef.current = opts?.onUnlocked ?? null
      const session = userId ? getE2eSessionState(workspaceId, userId) : null
      if (session?.webauthnProtected) setBiometricUnlockOpen(true)
      else if (session?.pinProtected) setPinUnlockOpen(true)
      else setUnlockOpen(true)
    },
    [workspaceId, userId]
  )

  const openSetup = useCallback((opts?: OpenSetupOptions) => {
    setSetupDefaultTrust(opts?.defaultTrustDevice ?? true)
    onSetupRef.current = opts?.onComplete ?? null
    setSetupOpen(true)
  }, [])

  const value = useMemo<E2eUnlockContextValue>(() => ({ openUnlock, openSetup }), [openUnlock, openSetup])

  return (
    <E2eUnlockContext.Provider value={value}>
      {children}
      {userId && (
        <>
          <PassphraseUnlockModal
            open={unlockOpen}
            workspaceId={workspaceId}
            userId={userId}
            defaultTrustDevice={unlockDefaultTrust}
            onOpenChange={setUnlockOpen}
            onUnlocked={() => onUnlockedRef.current?.()}
          />
          <PinUnlockModal
            open={pinUnlockOpen}
            workspaceId={workspaceId}
            userId={userId}
            onOpenChange={setPinUnlockOpen}
            onUnlocked={() => onUnlockedRef.current?.()}
            onUsePassphrase={() => {
              setPinUnlockOpen(false)
              setUnlockOpen(true)
            }}
          />
          <BiometricUnlockModal
            open={biometricUnlockOpen}
            workspaceId={workspaceId}
            userId={userId}
            onOpenChange={setBiometricUnlockOpen}
            onUnlocked={() => onUnlockedRef.current?.()}
            onUsePassphrase={() => {
              setBiometricUnlockOpen(false)
              setUnlockOpen(true)
            }}
          />
          <PassphraseSetupModal
            open={setupOpen}
            workspaceId={workspaceId}
            userId={userId}
            defaultTrustDevice={setupDefaultTrust}
            onOpenChange={setSetupOpen}
            onSetupComplete={() => onSetupRef.current?.()}
          />
        </>
      )}
    </E2eUnlockContext.Provider>
  )
}
