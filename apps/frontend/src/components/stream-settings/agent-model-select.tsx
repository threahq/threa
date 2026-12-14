import { useId, type ReactElement } from "react"
import { Check } from "lucide-react"
import type { CommandArgumentSuggestion } from "@threahq/types"
import { SearchableSelect } from "@/components/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { SETTING_CONTROL_CLASS, SettingRow, settingIds } from "@/components/settings/setting-primitives"
import { useBotModelSuggestions } from "@/hooks/use-session-starters"
import type { SessionCommandPicker } from "./use-session-command-pickers"

export const AGENT_MODEL_LABEL = "Model"
export const AGENT_THINKING_LABEL = "Thinking"

const UNSET_VALUE = "__runtime_default__"
const UNSET_LABEL = "Automatic"
const NO_SELECTION = ""

export const AUTOMATIC_MODEL: CommandArgumentSuggestion = { value: UNSET_VALUE, label: UNSET_LABEL }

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

const labelOf = (suggestion: CommandArgumentSuggestion): string => suggestion.label ?? suggestion.value

interface SessionCommandSelectProps extends SessionCommandPicker {
  disabled?: boolean
  triggerClassName?: string
  "aria-labelledby": string
}

interface ModelSearchSelectProps extends Omit<SessionCommandSelectProps, "aria-labelledby"> {
  "aria-labelledby"?: string
  contentClassName?: string
  trigger?: ReactElement
}

export function ModelSearchSelect({ suggestions, value, onPick, triggerClassName, ...props }: ModelSearchSelectProps) {
  return (
    <SearchableSelect
      className={triggerClassName}
      items={suggestions}
      value={suggestions.find((suggestion) => suggestion.value === value) ?? null}
      onChange={(suggestion) => onPick(suggestion.value)}
      getKey={(suggestion) => suggestion.value}
      getKeywords={(suggestion) => [labelOf(suggestion)]}
      placeholder={value ?? UNSET_LABEL}
      searchPlaceholder="Search models"
      emptyMessage="No model found."
      renderSelected={labelOf}
      renderItem={(suggestion, isSelected) => (
        <>
          <Check className={cn("mr-2 h-4 w-4", isSelected ? "opacity-100" : "opacity-0")} aria-hidden />
          <span className="truncate">{labelOf(suggestion)}</span>
        </>
      )}
      {...props}
    />
  )
}

export function SuggestionItems({ suggestions }: { suggestions: CommandArgumentSuggestion[] }) {
  return suggestions.map((suggestion) => (
    <SelectItem key={suggestion.value} value={suggestion.value}>
      {labelOf(suggestion)}
    </SelectItem>
  ))
}

export function SessionCommandSelect({
  suggestions,
  value,
  onPick,
  disabled,
  triggerClassName,
  "aria-labelledby": labelledBy,
}: SessionCommandSelectProps) {
  const selected = value !== null && suggestions.some((suggestion) => suggestion.value === value) ? value : NO_SELECTION
  return (
    <Select value={selected} onValueChange={onPick} disabled={disabled}>
      <SelectTrigger className={triggerClassName} aria-labelledby={labelledBy}>
        <SelectValue placeholder={value ?? UNSET_LABEL} />
      </SelectTrigger>
      <SelectContent>
        <SuggestionItems suggestions={suggestions} />
      </SelectContent>
    </Select>
  )
}

export function AgentModelSettingRow({
  suggestions,
  value,
  onChange,
  disabled,
}: AgentModelBinding & { disabled?: boolean }) {
  const anchor = useId()
  return (
    <SettingRow
      label={AGENT_MODEL_LABEL}
      anchor={anchor}
      labelFor={false}
      control={
        <ModelSearchSelect
          suggestions={[AUTOMATIC_MODEL, ...suggestions]}
          value={value ?? UNSET_VALUE}
          onPick={(picked) => onChange(picked === UNSET_VALUE ? null : picked)}
          disabled={disabled}
          triggerClassName={SETTING_CONTROL_CLASS}
          aria-labelledby={settingIds(anchor).label}
        />
      }
    />
  )
}
