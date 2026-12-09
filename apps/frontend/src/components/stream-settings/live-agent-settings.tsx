import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { toast } from "sonner"
import { StreamTypes, type CompanionMode, type ToolPrivacyPolicy } from "@threahq/types"
import { useUpdateCompanionMode, useUpdateToolPolicy } from "@/hooks/use-streams"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { useActiveBotPresence } from "@/hooks/use-active-bot-presence"
import { AgentSettingsPanel } from "./agent-settings-panel"
import { resolveCompanionSelection } from "./companion-agent-select"
import { AgentContextSummary } from "./agent-context-summary"

interface LiveAgentSettingsProps {
  workspaceId: string
  streamId: string
  companionMode: CompanionMode
  e2e: boolean
}

export function LiveAgentSettings({ workspaceId, streamId, companionMode, e2e }: LiveAgentSettingsProps) {
  const { mutateAsync: updateCompanionMode, isPending: companionBusy } = useUpdateCompanionMode(workspaceId, streamId)
  const { mutateAsync: updateToolPolicy, isPending: toolBusy } = useUpdateToolPolicy(workspaceId, streamId)
  const currentUser = useCurrentWorkspaceUser(workspaceId)
  const externalAgent = useActiveBotPresence(workspaceId, streamId)
  const personas = useCompanionRoster(workspaceId)
  const { workspaceDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)

  const bootstrap = useCachedStreamBootstrap(workspaceId, streamId, streamHydrationFallback(["stream"]))

  const isOwner = !!bootstrap?.stream && bootstrap.stream.createdBy === currentUser?.id

  const handleCompanion = async (mode: CompanionMode) => {
    if (mode === companionMode) return
    try {
      await updateCompanionMode({ companionMode: mode })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update companion mode")
    }
  }

  const { selectedPersonaId } = resolveCompanionSelection(personas, bootstrap?.stream?.companionPersonaId)

  const handlePersona = async (personaId: string) => {
    if (personaId === selectedPersonaId) return
    try {
      await updateCompanionMode({ companionMode, companionPersonaId: personaId })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update companion agent")
    }
  }

  const handleToolPolicy = async (next: ToolPrivacyPolicy) => {
    try {
      await updateToolPolicy(next)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update tool access")
    }
  }

  return (
    <AgentSettingsPanel
      companionMode={companionMode}
      onCompanionModeChange={handleCompanion}
      companionBusy={companionBusy}
      externalAgent={externalAgent}
      contextSummary={
        <AgentContextSummary
          workspaceId={workspaceId}
          personaId={selectedPersonaId}
          e2e={e2e}
          stream={{ id: streamId, type: bootstrap?.stream?.type ?? StreamTypes.SCRATCHPAD }}
          tools={isOwner ? undefined : { policy: bootstrap?.allowedToolCategories ?? null, viewerIsOwner: false }}
          variant="panel"
        />
      }
      personaPicker={
        !e2e
          ? {
              workspaceId,
              personas,
              selectedPersonaId,
              onChange: handlePersona,
              defaultBadges: { workspaceDefaultId: workspaceDefault?.id, personalDefaultId: personalDefault?.id },
              busy: companionBusy,
            }
          : undefined
      }
      toolPolicy={
        isOwner
          ? {
              value: bootstrap?.allowedToolCategories ?? null,
              onChange: handleToolPolicy,
              configuredCategories: bootstrap?.configuredToolCategories,
              e2e,
              busy: toolBusy,
            }
          : undefined
      }
    />
  )
}
