import { MessageSquare } from "@/components/icons"
import { CompanionModes } from "@threahq/types"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { SelectContent } from "@/components/ui/select"
import { INLINE_TRIGGER, InlinePicker, SENTENCE_LINE, SENTENCE_TITLE } from "@/components/ui/inline-picker"
import { cn } from "@/lib/utils"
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

export function useDraftAgentSentence(workspaceId: string, draftId: string) {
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
  const answeredBy = repliesValue === CompanionModes.OFF ? undefined : agentName

  const cantStart = botAnswers && currentBot !== null && !currentBot.canStart

  return { isLoaded, answeredBy, cantStart, agentValue, pickAgent, personaPicker, model, thinking }
}

type DraftAgentSentence = ReturnType<typeof useDraftAgentSentence>

export function DraftAgentInlinePicker({ sentence }: { sentence: DraftAgentSentence }) {
  if (!sentence.answeredBy) return null
  return (
    <InlinePicker
      label={settingDef("stream-agent").label}
      value={sentence.agentValue}
      shown={sentence.answeredBy}
      onPick={sentence.pickAgent}
    >
      <CompanionAgentOptions {...sentence.personaPicker} />
    </InlinePicker>
  )
}

export function DraftAgentTuning({
  sentence: { answeredBy, cantStart, model, thinking },
}: {
  sentence: DraftAgentSentence
}) {
  if (answeredBy && cantStart) {
    return (
      <EmptyDescription>
        {answeredBy} can&apos;t start right now. Check that its connector is running, or pick another agent.
      </EmptyDescription>
    )
  }
  if (!answeredBy || (!model && !thinking)) return null
  return (
    <EmptyDescription className={cn(SENTENCE_LINE, "flex flex-wrap items-baseline justify-center gap-x-1.5")}>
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
      {thinking && <SuggestionPicker label={AGENT_THINKING_LABEL} unset="automatic thinking" picker={thinking} />}
    </EmptyDescription>
  )
}

export function DraftEmptyState({ workspaceId, draftId }: DraftEmptyStateProps) {
  const sentence = useDraftAgentSentence(workspaceId, draftId)

  if (!sentence.isLoaded) return null

  return (
    <Empty className="h-full border-0">
      <EmptyHeader className="gap-3">
        <EmptyMedia variant="icon">
          <MessageSquare />
        </EmptyMedia>
        {sentence.answeredBy ? (
          <>
            <EmptyTitle className={SENTENCE_TITLE}>
              Talk to <DraftAgentInlinePicker sentence={sentence} />
            </EmptyTitle>
            <DraftAgentTuning sentence={sentence} />
          </>
        ) : (
          <>
            <EmptyTitle className={SENTENCE_TITLE}>Start a conversation</EmptyTitle>
            <EmptyDescription>Type a message below to begin this scratchpad.</EmptyDescription>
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
