import { CompanionModes } from "@threahq/types"
import { useDraftScratchpads } from "@/hooks/use-draft-scratchpads"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { defaultModelForPickedBot, useActiveBotPresence, useEligibleAgentBots } from "@/hooks/use-active-bot-presence"
import { useFreshStarter } from "@/hooks/use-session-starters"
import { AUTOMATIC_MODEL } from "./agent-model-select"
import type { SessionCommandPicker } from "./use-session-command-pickers"
import {
  useRecordLastAgentPick,
  type AgentPersonaBinding,
  type AgentPick,
  type ScratchpadAgent,
} from "./agent-settings-panel"
import {
  COMPANION_DEFAULT_TAGS,
  companionPickerValue,
  resolveCompanionSelection,
  type CompanionSelection,
} from "./companion-agent-select"

interface DraftAgentPicker {
  isLoaded: boolean
  agent: ScratchpadAgent
  currentBot: ReturnType<typeof useActiveBotPresence>
  persona: CompanionSelection
  personaPicker: AgentPersonaBinding
  onPick: (pick: AgentPick) => void
  agentModel: string | null
  model: SessionCommandPicker | undefined
}

export function useDraftAgentPicker(workspaceId: string, draftId: string): DraftAgentPicker {
  const { getScratchpad, updateScratchpad } = useDraftScratchpads(workspaceId)
  const draft = getScratchpad(draftId)
  const agentBotId = draft?.agentBotId ?? null
  const agentModel = draft?.agentModel ?? null
  const starter = useFreshStarter(workspaceId, agentBotId)
  const personas = useCompanionRoster(workspaceId)
  const bots = useEligibleAgentBots(workspaceId)
  const currentBot = useActiveBotPresence(workspaceId, draftId, agentBotId)
  const { effectiveDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)
  const recordLastPick = useRecordLastAgentPick()
  const preferences = usePreferencesOptional()?.preferences

  const onPick = (pick: AgentPick) => {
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

  const modelSuggestions = starter?.modelSuggestions ?? []
  const startModel = modelSuggestions.find((suggestion) => suggestion.value === starter?.startModel)?.value
  const model: SessionCommandPicker | undefined =
    modelSuggestions.length > 0
      ? {
          suggestions: startModel ? modelSuggestions : [AUTOMATIC_MODEL, ...modelSuggestions],
          value: agentModel ?? startModel ?? AUTOMATIC_MODEL.value,
          onPick: (picked) =>
            void updateScratchpad(draftId, { agentModel: picked === AUTOMATIC_MODEL.value ? undefined : picked }),
        }
      : undefined

  return {
    isLoaded: draft !== undefined,
    agent: { companionMode: draft?.companionMode ?? CompanionModes.OFF, agentBotId },
    agentModel,
    model,
    currentBot,
    persona: resolveCompanionSelection(personas, draft?.companionPersonaId, effectiveDefault),
    onPick,
    personaPicker: {
      workspaceId,
      personas,
      bots,
      currentBot,
      selectedPersonaId: companionPickerValue(personas, draft?.companionPersonaId),
      defaultOption: {
        persona: effectiveDefault,
        tag: personalDefault ? COMPANION_DEFAULT_TAGS.personal : COMPANION_DEFAULT_TAGS.workspace,
      },
    },
  }
}
