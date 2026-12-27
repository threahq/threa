import { useEffect, useState } from "react"
import { toast } from "sonner"
import { FingerprintPattern } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { tabOfSetting } from "@/components/settings/settings-registry"
import { useOptionalSettings } from "@/contexts/settings-context"
import { fingerprintPublicKey } from "@/lib/crypto/keys"
import { InvalidRecoveryCodeError } from "@/lib/crypto/recovery-code"
import {
  getE2eUnlockSlots,
  unlockWithPasskey,
  unlockWithPassphrase,
  unlockWithRecoveryCode,
  useE2eSession,
  useE2eUnlockSlots,
  type DeviceTrustResult,
} from "@/stores/e2e-session-store"
import { RevealablePassphraseInput } from "./revealable-passphrase-input"
import { StayUnlockedCheckbox } from "./stay-unlocked-checkbox"
import { passkeyFailureMessage } from "./use-register-passkey"

type UnlockMethod = "passkey" | "passphrase" | "recovery"

interface EncryptionUnlockModalProps {
  open: boolean
  workspaceId: string
  userId: string
  onOpenChange: (open: boolean) => void
  onUnlocked?: () => void
}

function MethodError({ children }: { children: string | null }) {
  if (!children) return null
  return (
    <p role="alert" className="text-xs text-destructive">
      {children}
    </p>
  )
}

export function EncryptionUnlockModal({
  open,
  workspaceId,
  userId,
  onOpenChange,
  onUnlocked,
}: EncryptionUnlockModalProps) {
  const session = useE2eSession(workspaceId, userId)
  const slots = useE2eUnlockSlots(workspaceId, userId)
  const settings = useOptionalSettings()
  const hasPasskey = slots.some((slot) => slot.kind === "passkey")
  const hasPassphrase = slots.some((slot) => slot.kind === "passphrase")
  const [useRecovery, setUseRecovery] = useState(false)
  const [passphrase, setPassphrase] = useState("")
  const [recoveryCode, setRecoveryCode] = useState("")
  const [pending, setPending] = useState<UnlockMethod | null>(null)
  const [error, setError] = useState<{ method: UnlockMethod; message: string } | null>(null)
  const [fingerprint, setFingerprint] = useState<string | null>(null)
  const [stayUnlocked, setStayUnlocked] = useState(true)

  useEffect(() => {
    let cancelled = false
    if (!session.publicKey) {
      setFingerprint(null)
      return
    }
    void fingerprintPublicKey(session.publicKey).then((fp) => {
      if (!cancelled) setFingerprint(fp)
    })
    return () => {
      cancelled = true
    }
  }, [session.publicKey])

  const showRecovery = useRecovery || (!hasPasskey && !hasPassphrase)

  const reset = () => {
    setUseRecovery(false)
    setPassphrase("")
    setRecoveryCode("")
    setPending(null)
    setError(null)
    setStayUnlocked(true)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && pending) return
    if (!next) reset()
    onOpenChange(next)
  }

  const nudgeRecoveryCode = () => {
    if (getE2eUnlockSlots(workspaceId, userId).some((slot) => slot.kind === "recovery")) return
    toast.warning("Create a recovery code so you can't get locked out.", {
      action: settings
        ? {
            label: "Create one",
            onClick: () =>
              settings.openSettings(tabOfSetting("encryption-recovery-code") ?? undefined, "encryption-recovery-code"),
          }
        : undefined,
    })
  }

  const attempt = async (
    method: UnlockMethod,
    run: () => Promise<DeviceTrustResult | undefined>,
    failure: (err: unknown) => string | null
  ) => {
    if (pending) return
    setPending(method)
    setError(null)
    try {
      const result = await run()
      if (result?.trustRequested && !result.trustPersisted) {
        toast.warning("Unlocked, but this device couldn't stay unlocked. You'll unlock again next time.")
      }
      reset()
      onUnlocked?.()
      onOpenChange(false)
      nudgeRecoveryCode()
    } catch (err) {
      const message = failure(err)
      setError(message ? { method, message } : null)
      setPending(null)
    }
  }

  const handlePasskey = () =>
    void attempt(
      "passkey",
      () => unlockWithPasskey(workspaceId, userId, { stayUnlocked }),
      (err) => passkeyFailureMessage(err, "Your passkey didn't unlock encryption. Try again, or use another way.")
    )

  const handlePassphrase = (event: React.FormEvent) => {
    event.preventDefault()
    if (passphrase.length === 0) return
    void attempt(
      "passphrase",
      () => unlockWithPassphrase(workspaceId, userId, passphrase, { stayUnlocked }),
      () => "That passphrase didn't unlock encryption. Check it and try again."
    )
  }

  const handleRecovery = (event: React.FormEvent) => {
    event.preventDefault()
    if (recoveryCode.trim().length === 0) return
    void attempt(
      "recovery",
      () => unlockWithRecoveryCode(workspaceId, userId, recoveryCode, { stayUnlocked }),
      (err) =>
        err instanceof InvalidRecoveryCodeError
          ? "A recovery code is 32 letters and numbers, in groups of four."
          : "That recovery code didn't unlock encryption. Check it and try again."
    )
  }

  const errorFor = (method: UnlockMethod) => (error?.method === method ? error.message : null)
  const busy = pending !== null

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange}>
      <ResponsiveDialogContent desktopClassName="sm:max-w-md">
        <ResponsiveDialogHeader className="px-6 pt-6">
          <ResponsiveDialogTitle>Unlock encrypted scratchpads</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {showRecovery
              ? "Enter the recovery code you saved when you set up encryption."
              : "Use any of your ways to unlock."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-4 py-4">
          {showRecovery ? (
            <form id="e2e-unlock-recovery-form" onSubmit={handleRecovery} className="space-y-2">
              <Label htmlFor="e2e-unlock-recovery-code">Recovery code</Label>
              <Input
                id="e2e-unlock-recovery-code"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={busy}
                placeholder="XXXX-XXXX-XXXX-XXXX-…"
                className="font-mono tracking-wider"
                aria-invalid={errorFor("recovery") !== null}
              />
              <MethodError>{errorFor("recovery")}</MethodError>
            </form>
          ) : (
            <>
              {hasPasskey && (
                <div className="space-y-2">
                  <Button type="button" size="lg" className="w-full gap-2" disabled={busy} onClick={handlePasskey}>
                    <FingerprintPattern aria-hidden className="h-5 w-5" />
                    {pending === "passkey" ? "Waiting for your passkey…" : "Unlock with passkey"}
                  </Button>
                  <MethodError>{errorFor("passkey")}</MethodError>
                </div>
              )}
              {hasPasskey && hasPassphrase && (
                <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden>
                  <span className="h-px flex-1 bg-border" />
                  or
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {hasPassphrase && (
                <form onSubmit={handlePassphrase} className="space-y-2">
                  <Label htmlFor="e2e-unlock-passphrase">Passphrase</Label>
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <RevealablePassphraseInput
                        id="e2e-unlock-passphrase"
                        value={passphrase}
                        onChange={(e) => setPassphrase(e.target.value)}
                        autoComplete="current-password"
                        autoFocus={!hasPasskey}
                        disabled={busy}
                        aria-invalid={errorFor("passphrase") !== null}
                      />
                    </div>
                    <Button
                      size="lg"
                      type="submit"
                      variant={hasPasskey ? "outline" : "default"}
                      disabled={busy || passphrase.length === 0}
                    >
                      {pending === "passphrase" ? "Unlocking…" : "Unlock"}
                    </Button>
                  </div>
                  <MethodError>{errorFor("passphrase")}</MethodError>
                </form>
              )}
            </>
          )}
          {(hasPasskey || hasPassphrase) && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="self-start px-0"
              disabled={busy}
              onClick={() => {
                setError(null)
                setUseRecovery(!showRecovery)
              }}
            >
              {showRecovery ? "Use another way" : "Use recovery code"}
            </Button>
          )}
          <StayUnlockedCheckbox
            id="e2e-unlock-trust-device"
            checked={stayUnlocked}
            onCheckedChange={setStayUnlocked}
            disabled={busy}
          />
          {fingerprint && (
            <p className="text-xs text-muted-foreground">
              Key fingerprint <span className="font-mono tracking-wider text-foreground">{fingerprint}</span>
            </p>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="gap-2 px-6 pb-6">
          <Button size="lg" type="button" variant="ghost" onClick={() => handleOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {showRecovery && (
            <Button
              size="lg"
              type="submit"
              form="e2e-unlock-recovery-form"
              disabled={busy || recoveryCode.trim().length === 0}
            >
              {pending === "recovery" ? "Unlocking…" : "Unlock"}
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
