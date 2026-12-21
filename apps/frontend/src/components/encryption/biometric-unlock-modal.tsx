import { useState } from "react"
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
import { unlockWithBiometric, useE2eSession } from "@/stores/e2e-session-store"

interface BiometricUnlockModalProps {
  open: boolean
  workspaceId: string
  userId: string
  onOpenChange: (open: boolean) => void
  onUnlocked?: () => void
  onUsePassphrase: () => void
}

export function BiometricUnlockModal({
  open,
  workspaceId,
  userId,
  onOpenChange,
  onUnlocked,
  onUsePassphrase,
}: BiometricUnlockModalProps) {
  const session = useE2eSession(workspaceId, userId)
  const [submitting, setSubmitting] = useState(false)

  const handleUnlock = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      await unlockWithBiometric(workspaceId, userId)
      setSubmitting(false)
      onUnlocked?.()
      onOpenChange(false)
    } catch {
      setSubmitting(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <ResponsiveDialogContent desktopClassName="sm:max-w-sm">
        <ResponsiveDialogHeader className="px-6 pt-6">
          <ResponsiveDialogTitle>Unlock with biometrics</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Use this device's fingerprint or face unlock to reopen your encrypted scratchpads.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="flex flex-col items-center gap-3 py-6">
          <Button type="button" size="lg" className="gap-2" disabled={submitting} onClick={handleUnlock}>
            <FingerprintPattern className="h-5 w-5" />
            {submitting ? "Waiting for biometrics…" : "Unlock with biometrics"}
          </Button>
          {session.error && <p className="text-center text-xs text-destructive">{session.error}</p>}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="px-6 pb-6">
          <Button size="lg" type="button" variant="ghost" onClick={onUsePassphrase} disabled={submitting}>
            Use passphrase
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
