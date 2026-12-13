import { useId } from "react"
import type { CommandArgumentSuggestion } from "@threahq/types"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SETTING_CONTROL_CLASS, SettingRow, settingIds } from "@/components/settings/setting-primitives"
import { useBotModelSuggestions } from "@/hooks/use-session-starters"

export const AGENT_MODEL_LABEL = "Model"

const UNSET_VALUE = "__runtime_default__"
const UNSET_LABEL = "Automatic"

export interface AgentModelBinding {
  suggestions: CommandArgumentSuggestion[]
  value: string | null
  onChange: (model: string | null) => void
}

export function useAgentModelBinding(
  workspaceId: string,
  botId: string | null,
  value: string | null,
  onChange: (model: string | null) => void
): AgentModelBinding | undefined {
  const suggestions = useBotModelSuggestions(workspaceId, botId)
  if (botId === null || suggestions.length === 0) return undefined
  return { suggestions, value, onChange }
}

interface AgentModelSelectProps extends AgentModelBinding {
  disabled?: boolean
  triggerClassName?: string
  "aria-labelledby": string
}

export function AgentModelSelect({
  suggestions,
  value,
  onChange,
  disabled,
  triggerClassName,
  "aria-labelledby": labelledBy,
}: AgentModelSelectProps) {
  const unoffered = value !== null && !suggestions.some((suggestion) => suggestion.value === value) ? value : null
  return (
    <Select
      value={value ?? UNSET_VALUE}
      onValueChange={(next) => onChange(next === UNSET_VALUE ? null : next)}
      disabled={disabled}
    >
      <SelectTrigger className={triggerClassName} aria-labelledby={labelledBy}>
        <SelectValue>{unoffered ?? undefined}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNSET_VALUE}>{UNSET_LABEL}</SelectItem>
        {suggestions.map((suggestion) => (
          <SelectItem key={suggestion.value} value={suggestion.value}>
            {suggestion.label ?? suggestion.value}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function AgentModelSettingRow({ disabled, ...binding }: AgentModelBinding & { disabled?: boolean }) {
  const anchor = useId()
  return (
    <SettingRow
      label={AGENT_MODEL_LABEL}
      anchor={anchor}
      labelFor={false}
      control={
        <AgentModelSelect
          {...binding}
          disabled={disabled}
          triggerClassName={SETTING_CONTROL_CLASS}
          aria-labelledby={settingIds(anchor).label}
        />
      }
    />
  )
}
