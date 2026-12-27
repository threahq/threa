import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { settingDef } from "@/components/settings/settings-registry"

const STAY_UNLOCKED = settingDef("encryption-keep-unlocked")

export function StayUnlockedCheckbox({
  id,
  checked,
  onCheckedChange,
  disabled,
}: {
  id: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-start gap-2 text-sm">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        className="mt-0.5"
      />
      <Label htmlFor={id} className="cursor-pointer font-normal leading-snug">
        {STAY_UNLOCKED.label}
        <span className="mt-0.5 block text-xs text-muted-foreground">{STAY_UNLOCKED.description}</span>
      </Label>
    </div>
  )
}
