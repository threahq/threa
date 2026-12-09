import { useId } from "react"
import { toast } from "sonner"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { SwitchSetting, settingIds } from "@/components/settings/setting-primitives"
import { SettingCheckboxList, type SettingCheckboxBleed } from "@/components/settings/setting-lists"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { settingDef } from "@/components/settings/settings-registry"
import { useUpdateToolPolicy } from "@/hooks/use-streams"
import { TOOL_PRIVACY_CATEGORY_LABELS, type ToolPrivacyCategory, type ToolPrivacyPolicy } from "@threahq/types"

type GateableCategory = Exclude<ToolPrivacyCategory, "messaging">

const CATEGORY_META: Record<GateableCategory, { description: string }> = {
  web: { description: "Web search, fetching public URLs, and internet in the sandbox." },
  workspace: { description: "Search this workspace's messages, streams, and memos, and run commands in a sandbox." },
  github: { description: "Read from connected GitHub." },
  linear: { description: "Read from connected Linear." },
}

const CATEGORY_OPTIONS: { value: GateableCategory; label: string; description: string }[] = (
  Object.keys(CATEGORY_META) as GateableCategory[]
).map((value) => ({ value, label: TOOL_PRIVACY_CATEGORY_LABELS[value], ...CATEGORY_META[value] }))

const ALL_GATEABLE: ToolPrivacyCategory[] = CATEGORY_OPTIONS.map((option) => option.value)

const ENCLAVE_TOOL_CATEGORIES = new Set<ToolPrivacyCategory>(["web"])
const NOT_IN_ENCLAVE_REASON = "Not available in encrypted scratchpads yet. Ariadne only has web tools there."

interface ToolPolicyControlProps {
  value: ToolPrivacyPolicy
  onChange: (next: ToolPrivacyPolicy) => void
  configuredCategories?: ToolPrivacyCategory[]
  e2e: boolean
  disabled?: boolean
}

export function ToolPolicyControl({ value, onChange, configuredCategories, e2e, disabled }: ToolPolicyControlProps) {
  const def = settingDef("stream-tools")
  const switchId = useId()
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <Label
          htmlFor={switchId}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col justify-center gap-1 font-normal sm:min-h-0 [@media(pointer:coarse)]:min-h-11"
        >
          <span id={`${switchId}-label`} className="text-sm font-medium leading-snug">
            {def.label}
          </span>
          <span id={`${switchId}-description`} className={SETTING_MUTED_NOTE_TEXT}>
            {def.description}
          </span>
        </Label>
        <Switch
          id={switchId}
          checked={value !== null}
          onCheckedChange={(on) => onChange(on ? [] : null)}
          disabled={disabled}
          aria-labelledby={`${switchId}-label`}
          aria-describedby={`${switchId}-description`}
        />
      </div>
      <ToolCategories
        value={value}
        onChange={onChange}
        configuredCategories={configuredCategories}
        e2e={e2e}
        disabled={disabled}
        labelledBy={`${switchId}-label`}
        bleed="inset"
      />
    </div>
  )
}

function ToolCategories({
  value,
  onChange,
  configuredCategories,
  e2e,
  disabled,
  labelledBy,
  bleed,
}: ToolPolicyControlProps & { labelledBy: string; bleed: SettingCheckboxBleed }) {
  const emptyId = useId()
  if (value === null) return null
  const allowed = new Set(value)
  const shown = new Set<ToolPrivacyCategory>([...(configuredCategories ?? ALL_GATEABLE), ...allowed])
  const items = CATEGORY_OPTIONS.filter((option) => shown.has(option.value)).map((option) => ({
    ...option,
    reason: e2e && !ENCLAVE_TOOL_CATEGORIES.has(option.value) ? NOT_IN_ENCLAVE_REASON : undefined,
  }))

  return (
    <div className="space-y-2">
      <SettingCheckboxList
        items={items}
        bleed={bleed}
        selected={allowed}
        disabled={disabled}
        onCheckedChange={(category, checked) => {
          const next = new Set(allowed)
          if (checked) next.add(category)
          else next.delete(category)
          onChange([...next])
        }}
        aria-labelledby={labelledBy}
        aria-describedby={allowed.size === 0 ? emptyId : undefined}
      />
      {allowed.size === 0 && (
        <p id={emptyId} className={SETTING_MUTED_NOTE_TEXT}>
          No tool groups picked. The agent can only read and reply.
        </p>
      )}
    </div>
  )
}

interface ToolPolicyPickerProps {
  workspaceId: string
  streamId: string
  value: ToolPrivacyPolicy
  configuredCategories?: ToolPrivacyCategory[]
  e2e: boolean
}

export function ToolPolicyPicker({ workspaceId, streamId, value, configuredCategories, e2e }: ToolPolicyPickerProps) {
  const { mutateAsync, isPending } = useUpdateToolPolicy(workspaceId, streamId)

  const handleChange = async (next: ToolPrivacyPolicy) => {
    try {
      await mutateAsync(next)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update tool access")
    }
  }

  return (
    <SwitchSetting
      setting="stream-tools"
      checked={value !== null}
      onCheckedChange={(on) => void handleChange(on ? [] : null)}
      disabled={isPending}
    >
      <ToolCategories
        value={value}
        onChange={(next) => void handleChange(next)}
        configuredCategories={configuredCategories}
        e2e={e2e}
        disabled={isPending}
        labelledBy={settingIds("stream-tools").label}
        bleed="card"
      />
    </SwitchSetting>
  )
}
