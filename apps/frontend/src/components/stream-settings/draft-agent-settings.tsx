import { CompanionModes, type CompanionMode, type ToolPrivacyCategory, type ToolPrivacyPolicy } from "@threahq/types"
import { useDraftScratchpads } from "@/hooks/use-draft-scratchpads"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { defaultModelForPickedBot, useActiveBotPresence, useEligibleAgentBots } from "@/hooks/use-active-bot-presence"
import { AgentSettingsPanel, useRecordLastAgentPick, type AgentPick } from "./agent-settings-panel"
import { COMPANION_DEFAULT_TAGS, companionPickerValue, companionPointerFromPickerValue } from "./companion-agent-select"
import { AgentContextSummary } from "./agent-context-summary"
import { useAgentModelBinding } from "./agent-model-select"

interface DraftAgentSettingsProps {
  workspaceId: string
  draftId: string
  companionMode: CompanionMode
  agentBotId: string | null
  agentModel: string | null
  allowedToolCategories: ToolPrivacyPolicy
  configuredCategories?: ToolPrivacyCategory[]
}

export function DraftAgentSettings({
  workspaceId,
  draftId,
  companionMode,
  agentBotId,
  agentModel,
  allowedToolCategories,
  configuredCategories,
}: DraftAgentSettingsProps) {
  const { getScratchpad, updateScratchpad } = useDraftScratchpads(workspaceId)
  const personas = useCompanionRoster(workspaceId)
  const bots = useEligibleAgentBots(workspaceId)
  const currentBot = useActiveBotPresence(workspaceId, draftId, agentBotId)
  const { effectiveDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)
  const recordLastPick = useRecordLastAgentPick()
  const preferences = usePreferencesOptional()?.preferences
  const model = useAgentModelBinding(workspaceId, agentBotId, agentModel, (next) => {
    void updateScratchpad(draftId, { agentModel: next ?? undefined })
  })

  const pickerValue = companionPickerValue(personas, getScratchpad(draftId)?.companionPersonaId)
  const personaId = companionPointerFromPickerValue(pickerValue) ?? effectiveDefault?.id

  const handlePick = (pick: AgentPick) => {
    recordLastPick(pick, agentBotId !== null)
    if (pick.kind === "bot") {
      void updateScratchpad(draftId, {
        agentBotId: pick.botId ?? undefined,
        agentModel: defaultModelForPickedBot(preferences, pick.botId),
        companionMode: CompanionModes.OFF,
      })
      return
    }
    const { companion } = pick
    void updateScratchpad(draftId, {
      companionMode: companion.companionMode,
      agentBotId: undefined,
      agentModel: undefined,
      ...(companion.companionPersonaId !== undefined && {
        companionPersonaId: companion.companionPersonaId ?? undefined,
      }),
    })
  }

  return (
    <AgentSettingsPanel
      agent={{ companionMode, agentBotId }}
      onPick={handlePick}
      model={model}
      contextSummary={
        <AgentContextSummary workspaceId={workspaceId} personaId={personaId} e2e={false} variant="panel" />
      }
      personaPicker={{
        workspaceId,
        personas,
        bots,
        currentBot,
        selectedPersonaId: pickerValue,
        defaultOption: {
          persona: effectiveDefault,
          tag: personalDefault ? COMPANION_DEFAULT_TAGS.personal : COMPANION_DEFAULT_TAGS.workspace,
        },
      }}
      toolPolicy={{
        value: allowedToolCategories,
        onChange: (next) => void updateScratchpad(draftId, { allowedToolCategories: next }),
        configuredCategories,
        e2e: false,
      }}
    />
  )
}
