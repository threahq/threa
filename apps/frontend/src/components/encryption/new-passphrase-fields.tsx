import { useMemo } from "react"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"
import { scorePassphrase, type PassphraseScore } from "./passphrase-strength"
import { RevealablePassphraseInput } from "./revealable-passphrase-input"

export const MIN_PASSPHRASE_LENGTH = 10

const STRENGTH_PIP_CLASSES = [
  "bg-destructive",
  "bg-destructive/80",
  "bg-muted-foreground",
  "bg-emerald-500/80",
  "bg-emerald-500",
] as const

export function newPassphraseReady(passphrase: string, confirm: string): boolean {
  return passphrase.length >= MIN_PASSPHRASE_LENGTH && passphrase === confirm
}

function PassphraseStrengthMeter({ score }: { score: PassphraseScore }) {
  return (
    <div className="space-y-1">
      <div className="flex gap-1" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className={cn("h-1 flex-1 rounded-full", i <= score.level ? STRENGTH_PIP_CLASSES[score.level] : "bg-muted")}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        <span className="font-medium text-foreground">{score.label}.</span> {score.description}
      </p>
    </div>
  )
}

export function NewPassphraseFields({
  idPrefix,
  passphrase,
  confirm,
  onPassphraseChange,
  onConfirmChange,
  disabled,
  autoFocus,
}: {
  idPrefix: string
  passphrase: string
  confirm: string
  onPassphraseChange: (value: string) => void
  onConfirmChange: (value: string) => void
  disabled?: boolean
  autoFocus?: boolean
}) {
  const tooShort = passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE_LENGTH
  const mismatched = confirm.length > 0 && passphrase !== confirm
  const strength = useMemo(() => scorePassphrase(passphrase), [passphrase])
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-passphrase`}>Passphrase</Label>
        <RevealablePassphraseInput
          id={`${idPrefix}-passphrase`}
          value={passphrase}
          onChange={(e) => onPassphraseChange(e.target.value)}
          autoComplete="new-password"
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={`At least ${MIN_PASSPHRASE_LENGTH} characters`}
          aria-invalid={tooShort}
        />
        {passphrase.length > 0 && <PassphraseStrengthMeter score={strength} />}
        {tooShort && <p className="text-xs text-destructive">Use at least {MIN_PASSPHRASE_LENGTH} characters.</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-passphrase-confirm`}>Confirm passphrase</Label>
        <RevealablePassphraseInput
          id={`${idPrefix}-passphrase-confirm`}
          value={confirm}
          onChange={(e) => onConfirmChange(e.target.value)}
          autoComplete="new-password"
          disabled={disabled}
          aria-invalid={mismatched}
        />
        {mismatched && <p className="text-xs text-destructive">Passphrases don't match.</p>}
      </div>
    </>
  )
}
