import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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
import { fingerprintPublicKey } from "@/lib/crypto/keys"
import { unlock, useE2eSession } from "@/stores/e2e-session-store"
import { RevealablePassphraseInput } from "./revealable-passphrase-input"

interface PassphraseUnlockModalProps {
  open: boolean
  workspaceId: string
  userId: string
  defaultTrustDevice?: boolean
  onOpenChange: (open: boolean) => void
  onUnlocked?: () => void
}

export function PassphraseUnlockModal({
  open,
  workspaceId,
  userId,
  defaultTrustDevice = true,
  onOpenChange,
  onUnlocked,
}: PassphraseUnlockModalProps) {
  const session = useE2eSession(workspaceId, userId)
  const [passphrase, setPassphrase] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fingerprint, setFingerprint] = useState<string | null>(null)
  const [trustDevice, setTrustDevice] = useState(defaultTrustDevice)

  useEffect(() => {
    if (open) setTrustDevice(defaultTrustDevice)
  }, [open, defaultTrustDevice])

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

  const reset = () => {
    setPassphrase("")
    setSubmitting(false)
    setError(null)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && submitting) return
    if (!next) reset()
    onOpenChange(next)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitting || passphrase.length === 0) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await unlock(workspaceId, userId, passphrase, { trustDevice })
      if (result?.trustRequested && !result.trustPersisted) {
        toast.warning("Unlocked, but couldn't keep you unlocked on this device. You'll need your passphrase next time.")
      }
      reset()
      onUnlocked?.()
      onOpenChange(false)
    } catch {
      setError("That passphrase didn't unlock the bundle. Try again.")
      setSubmitting(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange}>
      <ResponsiveDialogContent desktopClassName="sm:max-w-md">
        <ResponsiveDialogHeader className="px-6 pt-6">
          <ResponsiveDialogTitle>Unlock encrypted scratchpads</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Enter your passphrase to load the encryption key for this session. It's only kept in memory and is dropped
            when you sign out or lock the session.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <form onSubmit={handleSubmit}>
          <ResponsiveDialogBody className="space-y-4 py-4">
            {fingerprint && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Key fingerprint</p>
                <p className="font-mono text-xs tracking-wider text-foreground">{fingerprint}</p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="e2e-unlock-passphrase">Passphrase</Label>
              <RevealablePassphraseInput
                id="e2e-unlock-passphrase"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoComplete="current-password"
                autoFocus
                aria-invalid={error !== null}
              />
              {error && <p className="text-xs text-destructive">{error}</p>}
            </div>
            <div className="flex items-start gap-2 text-sm">
              <Checkbox
                id="e2e-unlock-trust-device"
                checked={trustDevice}
                onCheckedChange={(checked) => setTrustDevice(checked === true)}
                className="mt-0.5"
              />
              <Label htmlFor="e2e-unlock-trust-device" className="cursor-pointer font-normal leading-snug">
                Keep me unlocked on this device
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Stores an encrypted copy of your key on this device so it skips the passphrase next time — it never
                  leaves this device. Don't use on shared or public computers.
                </span>
              </Label>
            </div>
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter className="gap-2 px-6 pb-6">
            <Button
              size="lg"
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button size="lg" type="submit" disabled={submitting || passphrase.length === 0}>
              {submitting ? "Unlocking…" : "Unlock"}
            </Button>
          </ResponsiveDialogFooter>
        </form>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
