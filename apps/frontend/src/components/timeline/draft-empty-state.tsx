import type { ReactNode } from "react"
import { MessageSquare } from "lucide-react"
import { CompanionModes } from "@threahq/types"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { Select, SelectContent, SelectTrigger } from "@/components/ui/select"
import { settingDef } from "@/components/settings/settings-registry"
import { agentControls } from "@/components/stream-settings/agent-settings-panel"
import {
  AGENT_MODEL_LABEL,
  AGENT_THINKING_LABEL,
  ModelSearchSelect,
  modelName,
  SuggestionItems,
} from "@/components/stream-settings/agent-model-select"
import { CompanionAgentOptions } from "@/components/stream-settings/companion-agent-select"
import { useDraftAgentPicker } from "@/components/stream-settings/use-draft-agent-picker"
import {
  useSessionCommandPickers,
  type SessionCommandPicker,
} from "@/components/stream-settings/use-session-command-pickers"

interface DraftEmptyStateProps {
  workspaceId: string
  draftId: string
}

export function DraftEmptyState({ workspaceId, draftId }: DraftEmptyStateProps) {
  const { isLoaded, agent, agentModel, model, currentBot, persona, personaPicker, onPick } = useDraftAgentPicker(
    workspaceId,
    draftId
  )
  const { thinking } = useSessionCommandPickers(workspaceId, draftId, { agentBotId: agent.agentBotId, agentModel })
  const { botAnswers, repliesValue, agentValue, pickAgent } = agentControls(
    agent,
    personaPicker.selectedPersonaId,
    onPick
  )

  const agentName = botAnswers ? currentBot?.bot.name : persona.companionName

  if (!isLoaded) return null

  return (
    <Empty className="h-full border-0">
      <EmptyHeader className="gap-3">
        <EmptyMedia variant="icon">
          <MessageSquare />
        </EmptyMedia>
        {!agentName || repliesValue === CompanionModes.OFF ? (
          <>
            <EmptyTitle>Start a conversation</EmptyTitle>
            <EmptyDescription>Type a message below to begin this scratchpad.</EmptyDescription>
          </>
        ) : (
          <>
            <EmptyTitle>
              Talk to{" "}
              <InlinePicker
                label={settingDef("stream-agent").label}
                value={agentValue}
                shown={agentName}
                onPick={pickAgent}
              >
                <CompanionAgentOptions {...personaPicker} />
              </InlinePicker>
            </EmptyTitle>
            {(model || thinking) && (
              <EmptyDescription className="flex flex-wrap items-baseline justify-center gap-x-1.5">
                {model && (
                  <ModelSearchSelect
                    {...model}
                    contentClassName="min-w-56"
                    trigger={
                      <button
                        type="button"
                        role="combobox"
                        aria-haspopup="listbox"
                        aria-label={AGENT_MODEL_LABEL}
                        className={INLINE_TRIGGER}
                      >
                        {shownModel(model)}
                      </button>
                    }
                  />
                )}
                {model && thinking && <span>on</span>}
                {thinking && (
                  <SuggestionPicker label={AGENT_THINKING_LABEL} unset="automatic thinking" picker={thinking} />
                )}
              </EmptyDescription>
            )}
          </>
        )}
      </EmptyHeader>
    </Empty>
  )
}

function offered({ suggestions, value }: SessionCommandPicker) {
  return suggestions.find((suggestion) => suggestion.value === value)
}

function shownModel(picker: SessionCommandPicker): string {
  const picked = offered(picker)
  return picked ? modelName(picked, picker.suggestions) : (picker.value ?? "automatic model")
}

function shownValue(picker: SessionCommandPicker, unset: string): string {
  return offered(picker)?.label ?? picker.value ?? unset
}

function SuggestionPicker({ label, unset, picker }: { label: string; unset: string; picker: SessionCommandPicker }) {
  return (
    <InlinePicker
      label={label}
      value={offered(picker)?.value ?? ""}
      shown={shownValue(picker, unset)}
      onPick={picker.onPick}
    >
      <SelectContent>
        <SuggestionItems suggestions={picker.suggestions} />
      </SelectContent>
    </InlinePicker>
  )
}

const INLINE_TRIGGER =
  "relative inline-flex h-auto w-auto rounded-sm border-0 bg-transparent p-0 text-[length:inherit] underline decoration-muted-foreground/60 underline-offset-4 outline-none ring-ring ring-offset-background after:absolute after:-inset-x-2 after:-inset-y-2.5 hover:decoration-current focus:ring-0 focus:ring-offset-0 focus-visible:ring-2 focus-visible:ring-offset-2 [&>svg]:hidden"

function InlinePicker({
  label,
  value,
  shown,
  onPick,
  children,
}: {
  label: string
  value: string | undefined
  shown: string
  onPick: (value: string) => void
  children: ReactNode
}) {
  return (
    <Select value={value} onValueChange={onPick}>
      <SelectTrigger aria-label={label} className={INLINE_TRIGGER}>
        {shown}
      </SelectTrigger>
      {children}
    </Select>
  )
}
