import { useId } from "react"
import { Globe, Lock, type LucideIcon } from "@/components/icons"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { RULED_ROWS } from "@/components/ui/ruled-rows"
import { cn } from "@/lib/utils"
import { GuestPublicIcon, VISIBILITY_LABELS } from "@/lib/stream-visuals"
import type { Visibility } from "@threahq/types"

export const VISIBILITY_HINTS: Record<Visibility, string> = {
  public: "Members can find and join.",
  guest_public: "Members and guests can find and join.",
  private: "Only invited members can access.",
}

const VISIBILITY_OPTIONS: readonly { value: Visibility; icon: LucideIcon }[] = [
  { value: "public", icon: Globe },
  { value: "guest_public", icon: GuestPublicIcon },
  { value: "private", icon: Lock },
]

interface VisibilityPickerProps {
  value: Visibility
  onChange: (value: Visibility) => void
  disabled?: boolean
}

export function VisibilityPicker({ value, onChange, disabled }: VisibilityPickerProps) {
  const baseId = useId()
  return (
    <RadioGroup
      aria-label="Visibility"
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const option = VISIBILITY_OPTIONS.find((candidate) => candidate.value === next)
        if (option) onChange(option.value)
      }}
      className={cn("gap-0", RULED_ROWS)}
    >
      {VISIBILITY_OPTIONS.map(({ value: option, icon: Icon }) => {
        const id = `${baseId}-${option}`
        return (
          <label
            key={option}
            htmlFor={id}
            className="flex min-h-11 cursor-pointer items-center gap-3 py-2.5 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span id={`${id}-label`} className="block text-sm font-medium leading-snug">
                {VISIBILITY_LABELS[option]}
              </span>
              <span id={`${id}-hint`} className="block text-xs leading-snug text-muted-foreground">
                {VISIBILITY_HINTS[option]}
              </span>
            </span>
            <RadioGroupItem
              id={id}
              value={option}
              aria-labelledby={`${id}-label`}
              aria-describedby={`${id}-hint`}
              className="shrink-0"
            />
          </label>
        )
      })}
    </RadioGroup>
  )
}
