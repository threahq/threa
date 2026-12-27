import { useState } from "react"
import { toast } from "sonner"
import { FingerprintPattern } from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { isWebAuthnAvailable } from "@/lib/crypto/passkey"
import { setupNewKey, type SetupResult } from "@/stores/e2e-session-store"
import { NewPassphraseFields, newPassphraseReady } from "./new-passphrase-fields"
import { RecoveryCodePanel } from "./recovery-code-panel"
import { StayUnlockedCheckbox } from "./stay-unlocked-checkbox"
import { passkeyFailureMessage, useRegisterPasskey } from "./use-register-passkey"

type SetupStep = "choose" | "passphrase" | "recovery"

interface EncryptionSetupModalProps {
  open: boolean
  workspaceId: string
  userId: string
  onOpenChange: (open: boolean) => void
  onSetupComplete?: () => void
}

export function EncryptionSetupModal({
  open,
  workspaceId,
  userId,
  onOpenChange,
  onSetupComplete,
}: EncryptionSetupModalProps) {
  const passkeysAvailable = isWebAuthnAvailable()
  const firstStep: SetupStep = passkeysAvailable ? "choose" : "passphrase"
  const [step, setStep] = useState<SetupStep>(firstStep)
  const [stayUnlocked, setStayUnlocked] = useState(true)
  const [passphrase, setPassphrase] = useState("")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const registerPasskey = useRegisterPasskey(workspaceId, userId)

  const reset = () => {
    setStep(firstStep)
    setStayUnlocked(true)
    setPassphrase("")
    setConfirm("")
    setBusy(false)
    setError(null)
    setRecoveryCode(null)
    setSaved(false)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && (busy || step === "recovery")) return
    if (!next) reset()
    onOpenChange(next)
  }

  const finishSetup = (result: SetupResult) => {
    if (result.trustRequested && !result.trustPersisted) {
      toast.warning("Encryption is on, but this device couldn't stay unlocked. You'll unlock again next time.")
    }
    setRecoveryCode(result.recoveryCode)
    setStep("recovery")
    setBusy(false)
  }

  const handleUsePasskey = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const passkey = await registerPasskey()
      finishSetup(await setupNewKey(workspaceId, userId, { passkey, stayUnlocked }))
    } catch (err) {
      setError(passkeyFailureMessage(err, "Couldn't set up encryption with that passkey. Try again."))
      setBusy(false)
    }
  }

  const handleUsePassphrase = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || !newPassphraseReady(passphrase, confirm)) return
    setBusy(true)
    setError(null)
    try {
      finishSetup(await setupNewKey(workspaceId, userId, { passphrase, stayUnlocked }))
    } catch {
      setError("Couldn't set up encryption. Check your connection and try again.")
      setBusy(false)
    }
  }

  const handleContinue = () => {
    if (!saved) return
    reset()
    onSetupComplete?.()
    onOpenChange(false)
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange} disableSnapPoints>
      <ResponsiveDialogContent
        hideCloseButton={step === "recovery"}
        desktopClassName="sm:flex sm:max-h-[90dvh] sm:max-w-md sm:flex-col sm:gap-0"
        drawerClassName="flex max-h-[92dvh] flex-col gap-0"
      >
        {step === "recovery" && recoveryCode ? (
          <>
            <ResponsiveDialogHeader className="px-6 pt-6">
              <ResponsiveDialogTitle>Save your recovery code</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                If you lose your passkey or forget your passphrase, this code is the only way back in. You'll only see
                it now.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <ResponsiveDialogBody className="py-4">
              <RecoveryCodePanel workspaceId={workspaceId} code={recoveryCode} saved={saved} onSavedChange={setSaved} />
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter className="px-6 pb-6">
              <Button size="lg" type="button" disabled={!saved} onClick={handleContinue}>
                Continue
              </Button>
            </ResponsiveDialogFooter>
          </>
        ) : (
          <>
            <ResponsiveDialogHeader className="px-6 pt-6">
              <ResponsiveDialogTitle>Set up encrypted scratchpads</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Only your devices can read what you write in them. Choose how you'll unlock.
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            {step === "choose" ? (
              <>
                <ResponsiveDialogBody className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Button
                      type="button"
                      size="lg"
                      className="w-full gap-2"
                      disabled={busy}
                      onClick={() => void handleUsePasskey()}
                    >
                      <FingerprintPattern aria-hidden className="h-5 w-5" />
                      {busy ? "Waiting for your passkey…" : "Use a passkey"}
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      Your fingerprint, face or device PIN. Passkeys sync to your other devices, and your phone can
                      unlock a computer.
                    </p>
                    {error && (
                      <p role="alert" className="text-xs text-destructive">
                        {error}
                      </p>
                    )}
                  </div>
                  <StayUnlockedCheckbox
                    id="e2e-setup-trust-device"
                    checked={stayUnlocked}
                    onCheckedChange={setStayUnlocked}
                    disabled={busy}
                  />
                </ResponsiveDialogBody>
                <ResponsiveDialogFooter className="gap-2 px-6 pb-6">
                  <Button
                    size="lg"
                    type="button"
                    variant="ghost"
                    onClick={() => handleOpenChange(false)}
                    disabled={busy}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="lg"
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setError(null)
                      setStep("passphrase")
                    }}
                  >
                    Use a passphrase instead
                  </Button>
                </ResponsiveDialogFooter>
              </>
            ) : (
              <form onSubmit={handleUsePassphrase} className="flex min-h-0 flex-1 flex-col">
                <ResponsiveDialogBody className="space-y-4 py-4">
                  <NewPassphraseFields
                    idPrefix="e2e"
                    passphrase={passphrase}
                    confirm={confirm}
                    onPassphraseChange={setPassphrase}
                    onConfirmChange={setConfirm}
                    disabled={busy}
                    autoFocus
                  />
                  <StayUnlockedCheckbox
                    id="e2e-setup-trust-device"
                    checked={stayUnlocked}
                    onCheckedChange={setStayUnlocked}
                    disabled={busy}
                  />
                  {error && (
                    <p role="alert" className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </ResponsiveDialogBody>
                <ResponsiveDialogFooter className="gap-2 px-6 pb-6">
                  <Button
                    size="lg"
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => (passkeysAvailable ? setStep("choose") : handleOpenChange(false))}
                  >
                    {passkeysAvailable ? "Back" : "Cancel"}
                  </Button>
                  <Button size="lg" type="submit" disabled={busy || !newPassphraseReady(passphrase, confirm)}>
                    {busy ? "Setting up…" : "Continue"}
                  </Button>
                </ResponsiveDialogFooter>
              </form>
            )}
          </>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
