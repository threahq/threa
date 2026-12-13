import { CompanionModes } from "@threahq/types"
import { useDraftScratchpads } from "@/hooks/use-draft-scratchpads"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { defaultModelForPickedBot, useActiveBotPresence, useEligibleAgentBots } from "@/hooks/use-active-bot-presence"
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
  agent: ScratchpadAgent
  agentModel: string | null
  currentBot: ReturnType<typeof useActiveBotPresence>
  persona: CompanionSelection
  personaPicker: AgentPersonaBinding
  onPick: (pick: AgentPick) => void
  pickModel: (model: string) => void
}

export function useDraftAgentPicker(workspaceId: string, draftId: string): DraftAgentPicker {
  const { getScratchpad, updateScratchpad } = useDraftScratchpads(workspaceId)
  const draft = getScratchpad(draftId)
  const agentBotId = draft?.agentBotId ?? null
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

  return {
    agent: { companionMode: draft?.companionMode ?? CompanionModes.OFF, agentBotId },
    agentModel: draft?.agentModel ?? null,
    currentBot,
    persona: resolveCompanionSelection(personas, draft?.companionPersonaId, effectiveDefault),
    onPick,
    pickModel: (model) => void updateScratchpad(draftId, { agentModel: model }),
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
