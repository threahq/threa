import { useCallback, useId, type ReactNode } from "react"
import { Link } from "react-router-dom"
import {
  CompanionModes,
  type CompanionMode,
  type ToolPrivacyCategory,
  type ToolPrivacyPolicy,
  type UpdateCompanionModeInput,
} from "@threahq/types"
import { Label } from "@/components/ui/label"
import type { AgentBot } from "@/hooks/use-active-bot-presence"
import { settingDef } from "@/components/settings/settings-registry"
import { SegmentedControl } from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { useSettingHref } from "@/hooks/use-setting-href"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { ToolPolicyControl } from "./tool-policy-picker"
import { AGENT_MODEL_LABEL, AGENT_THINKING_LABEL, ModelSearchSelect, SessionCommandSelect } from "./agent-model-select"
import type { SessionCommandPicker, SessionCommandPickers } from "./use-session-command-pickers"
import {
  CompanionAgentSelect,
  botIdFromPickerValue,
  botPickerValue,
  companionPointerFromPickerValue,
  type CompanionDefaultBadges,
  type CompanionPersona,
} from "./companion-agent-select"

export interface AgentToolPolicyBinding {
  value: ToolPrivacyPolicy
  onChange: (next: ToolPrivacyPolicy) => void
  configuredCategories?: ToolPrivacyCategory[]
  e2e: boolean
  busy?: boolean
}

export interface AgentPersonaBinding {
  workspaceId: string
  personas: CompanionPersona[]
  selectedPersonaId: string | undefined
  bots?: AgentBot[]
  currentBot?: AgentBot | null
  defaultOption?: { persona: CompanionPersona | undefined; tag: string }
  defaultBadges?: CompanionDefaultBadges
}

export interface ScratchpadAgent {
  companionMode: CompanionMode
  agentBotId: string | null
}

export type AgentPick =
  | { kind: "companion"; companion: UpdateCompanionModeInput }
  | { kind: "bot"; botId: string | null }

interface AgentControls {
  botAnswers: boolean
  repliesValue: CompanionMode
  agentValue: string | undefined
  pickReplies: (mode: CompanionMode) => void
  pickAgent: (value: string) => void
}

export function repliesValueOf(agent: ScratchpadAgent): CompanionMode {
  return agent.agentBotId !== null ? CompanionModes.ON : agent.companionMode
}

export function answererName(
  agent: ScratchpadAgent,
  currentBot: AgentBot | null | undefined,
  personas: readonly CompanionPersona[],
  companionName: string
): string | undefined {
  if (agent.agentBotId !== null) return currentBot?.bot.name
  return personas.length > 0 ? companionName : undefined
}

export function agentControls(
  agent: ScratchpadAgent,
  selectedPersonaId: string | undefined,
  onPick: (pick: AgentPick) => void
): AgentControls {
  const botAnswers = agent.agentBotId !== null
  const repliesValue = repliesValueOf(agent)
  const agentValue = agent.agentBotId !== null ? botPickerValue(agent.agentBotId) : selectedPersonaId
  return {
    botAnswers,
    repliesValue,
    agentValue,
    pickReplies: (mode) => {
      if (mode === repliesValue) return
      onPick(botAnswers ? { kind: "bot", botId: null } : { kind: "companion", companion: { companionMode: mode } })
    },
    pickAgent: (value) => {
      if (value === agentValue) return
      const botId = botIdFromPickerValue(value)
      if (botId) {
        onPick({ kind: "bot", botId })
        return
      }
      onPick({
        kind: "companion",
        companion: {
          companionMode: botAnswers ? CompanionModes.ON : agent.companionMode,
          companionPersonaId: companionPointerFromPickerValue(value),
        },
      })
    },
  }
}

function lastAgentPick(pick: AgentPick, botAnswered: boolean): string | null | undefined {
  if (pick.kind === "bot") return pick.botId ?? undefined
  return botAnswered ? null : undefined
}

export function useRecordLastAgentPick(): (pick: AgentPick, botAnswered: boolean) => void {
  const updatePreference = usePreferencesOptional()?.updatePreference
  return useCallback(
    (pick, botAnswered) => {
      const last = lastAgentPick(pick, botAnswered)
      if (last === undefined || !updatePreference) return
      updatePreference("lastAgentBotId", last, { errorShownInPlace: true }).catch(() => undefined)
    },
    [updatePreference]
  )
}

interface AgentSettingsPanelProps {
  agent: ScratchpadAgent
  onPick: (pick: AgentPick) => void
  busy?: boolean
  personaPicker?: AgentPersonaBinding
  sessionCommands?: SessionCommandPickers
  toolPolicy?: AgentToolPolicyBinding
  contextSummary?: ReactNode
}

export function AgentSettingsPanel({
  agent,
  onPick,
  busy,
  personaPicker,
  sessionCommands,
  toolPolicy,
  contextSummary,
}: AgentSettingsPanelProps) {
  const repliesLabelId = useId()
  const agentLabelId = useId()
  const agentHintId = useId()
  const { botAnswers, repliesValue, agentValue, pickReplies, pickAgent } = agentControls(
    agent,
    personaPicker?.selectedPersonaId,
    onPick
  )

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label id={repliesLabelId} className="text-sm font-medium">
          {settingDef("stream-replies").label}
        </Label>
        <SegmentedControl
          options={REPLY_OPTIONS}
          value={repliesValue}
          onValueChange={(next) => pickReplies(next as CompanionMode)}
          disabled={busy}
          aria-labelledby={repliesLabelId}
          className="w-full"
        />
      </div>

      {personaPicker && (
        <div className="space-y-2">
          <Label id={agentLabelId} className="text-sm font-medium">
            {settingDef("stream-agent").label}
          </Label>
          <CompanionAgentSelect
            workspaceId={personaPicker.workspaceId}
            personas={personaPicker.personas}
            bots={personaPicker.bots}
            currentBot={personaPicker.currentBot}
            value={agentValue}
            onChange={pickAgent}
            defaultOption={personaPicker.defaultOption}
            defaultBadges={personaPicker.defaultBadges}
            disabled={busy}
            triggerClassName="w-full"
            aria-labelledby={agentLabelId}
            aria-describedby={agentHintId}
          />
          <p id={agentHintId} className={SETTING_MUTED_NOTE_TEXT}>
            Threads use this agent too. Running sessions keep theirs. <DefaultAgentLink />
          </p>
        </div>
      )}

      {sessionCommands?.model && (
        <SessionCommandRow
          label={AGENT_MODEL_LABEL}
          picker={sessionCommands.model}
          disabled={busy}
          select={ModelSearchSelect}
        />
      )}
      {sessionCommands?.thinking && (
        <SessionCommandRow label={AGENT_THINKING_LABEL} picker={sessionCommands.thinking} disabled={busy} />
      )}

      {toolPolicy && !botAnswers && (
        <div className="border-t pt-4">
          <ToolPolicyControl
            value={toolPolicy.value}
            onChange={toolPolicy.onChange}
            configuredCategories={toolPolicy.configuredCategories}
            e2e={toolPolicy.e2e}
            disabled={toolPolicy.busy}
          />
        </div>
      )}

      {!botAnswers && contextSummary}
    </div>
  )
}

export function SessionCommandRow({
  label,
  picker,
  disabled,
  select: SelectControl = SessionCommandSelect,
}: {
  label: string
  picker: SessionCommandPicker
  disabled?: boolean
  select?: typeof SessionCommandSelect
}) {
  const labelId = useId()
  return (
    <div className="space-y-2">
      <Label id={labelId} className="text-sm font-medium">
        {label}
      </Label>
      <SelectControl {...picker} disabled={disabled} triggerClassName="w-full" aria-labelledby={labelId} />
    </div>
  )
}

const REPLY_OPTIONS = [
  { value: CompanionModes.ON, label: "On" },
  { value: CompanionModes.OFF, label: "Quiet" },
] as const

function DefaultAgentLink() {
  const href = useSettingHref("default-companion")
  if (!href) return null
  return (
    <Link to={href} className="font-medium text-foreground underline underline-offset-4">
      Change default
    </Link>
  )
}
