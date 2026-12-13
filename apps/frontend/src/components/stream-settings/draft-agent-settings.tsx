import type { ToolPrivacyCategory, ToolPrivacyPolicy } from "@threahq/types"
import { useDraftScratchpads } from "@/hooks/use-draft-scratchpads"
import { AgentSettingsPanel } from "./agent-settings-panel"
import { AgentContextSummary } from "./agent-context-summary"
import { useDraftAgentPicker } from "./use-draft-agent-picker"
import type { SessionCommandPickers } from "./use-session-command-pickers"

interface DraftAgentSettingsProps {
  workspaceId: string
  draftId: string
  allowedToolCategories: ToolPrivacyPolicy
  configuredCategories?: ToolPrivacyCategory[]
  sessionCommands: SessionCommandPickers
}

export function DraftAgentSettings({
  workspaceId,
  draftId,
  allowedToolCategories,
  configuredCategories,
  sessionCommands,
}: DraftAgentSettingsProps) {
  const { updateScratchpad } = useDraftScratchpads(workspaceId)
  const { agent, onPick, persona, personaPicker } = useDraftAgentPicker(workspaceId, draftId)

  return (
    <AgentSettingsPanel
      agent={agent}
      onPick={onPick}
      sessionCommands={sessionCommands}
      contextSummary={
        <AgentContextSummary
          workspaceId={workspaceId}
          personaId={persona.selectedPersonaId}
          e2e={false}
          variant="panel"
        />
      }
      personaPicker={personaPicker}
      toolPolicy={{
        value: allowedToolCategories,
        onChange: (next) => void updateScratchpad(draftId, { allowedToolCategories: next }),
        configuredCategories,
        e2e: false,
      }}
    />
  )
}
