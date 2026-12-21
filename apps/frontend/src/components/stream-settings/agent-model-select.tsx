import { useId, type ReactElement } from "react"
import { Check } from "@/components/icons"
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

function sharesLabel(model: CommandArgumentSuggestion, offered: CommandArgumentSuggestion[]): boolean {
  return offered.some((other) => other.value !== model.value && labelOf(other) === labelOf(model))
}

function modelDetail(model: CommandArgumentSuggestion, offered: CommandArgumentSuggestion[]): string | undefined {
  return model.description ?? model.provider ?? (sharesLabel(model, offered) ? model.value : undefined)
}

export function modelName(model: CommandArgumentSuggestion, offered: CommandArgumentSuggestion[]): string {
  const provider = model.provider ?? (sharesLabel(model, offered) ? (model.description ?? model.value) : undefined)
  return provider ? `${labelOf(model)} (${provider})` : labelOf(model)
}

function shownSuggestion({ label, value }: CommandArgumentSuggestion): string {
  return label ?? value.charAt(0).toUpperCase() + value.slice(1)
}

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
      getKeywords={(suggestion) => [labelOf(suggestion), suggestion.description ?? suggestion.value]}
      placeholder={value ?? UNSET_LABEL}
      searchPlaceholder="Search models"
      emptyMessage="No model found."
      renderSelected={(suggestion) => modelName(suggestion, suggestions)}
      renderItem={(suggestion, isSelected) => {
        const detail = modelDetail(suggestion, suggestions)
        return (
          <>
            <Check className={cn("mr-2 h-4 w-4 shrink-0", isSelected ? "opacity-100" : "opacity-0")} aria-hidden />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-[13px] font-medium">{labelOf(suggestion)}</span>
              {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
            </span>
          </>
        )
      }}
      {...props}
    />
  )
}

export function SuggestionItems({ suggestions }: { suggestions: CommandArgumentSuggestion[] }) {
  return suggestions.map((suggestion) => (
    <SelectItem key={suggestion.value} value={suggestion.value}>
      {shownSuggestion(suggestion)}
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
        <SelectValue placeholder={value === null ? UNSET_LABEL : shownSuggestion({ value })} />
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
