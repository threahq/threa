import { useState } from "react"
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
import { isValidPin } from "@/lib/crypto/pin-device-key"
import { unlockWithPin, useE2eSession } from "@/stores/e2e-session-store"
import { PinInput } from "./pin-input"

interface PinUnlockModalProps {
  open: boolean
  workspaceId: string
  userId: string
  onOpenChange: (open: boolean) => void
  onUnlocked?: () => void
  onUsePassphrase: () => void
}

export function PinUnlockModal({
  open,
  workspaceId,
  userId,
  onOpenChange,
  onUnlocked,
  onUsePassphrase,
}: PinUnlockModalProps) {
  const session = useE2eSession(workspaceId, userId)
  const [pin, setPin] = useState("")
  const [submitting, setSubmitting] = useState(false)

  const reset = () => {
    setPin("")
    setSubmitting(false)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && submitting) return
    if (!next) reset()
    onOpenChange(next)
  }

  const submit = async (candidate: string) => {
    if (submitting || !isValidPin(candidate)) return
    setSubmitting(true)
    try {
      await unlockWithPin(workspaceId, userId, candidate)
      reset()
      onUnlocked?.()
      onOpenChange(false)
    } catch {
      setPin("")
      setSubmitting(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange}>
      <ResponsiveDialogContent desktopClassName="sm:max-w-sm">
        <ResponsiveDialogHeader className="px-6 pt-6">
          <ResponsiveDialogTitle>Enter your PIN</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Unlock encrypted scratchpads on this device with your quick-unlock PIN.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit(pin)
          }}
        >
          <ResponsiveDialogBody className="space-y-3 py-4">
            <PinInput
              value={pin}
              onChange={setPin}
              onComplete={(v) => void submit(v)}
              disabled={submitting}
              autoFocus
              ariaLabel="Quick-unlock PIN"
            />
            {session.error && <p className="text-center text-xs text-destructive">{session.error}</p>}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter className="gap-2 px-6 pb-6">
            <Button size="lg" type="button" variant="ghost" onClick={onUsePassphrase} disabled={submitting}>
              Use passphrase
            </Button>
            <Button size="lg" type="submit" disabled={submitting || !isValidPin(pin)}>
              {submitting ? "Unlocking…" : "Unlock"}
            </Button>
          </ResponsiveDialogFooter>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
