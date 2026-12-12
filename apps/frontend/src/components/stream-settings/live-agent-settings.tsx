import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { toast } from "sonner"
import { StreamTypes, type CompanionMode, type ToolPrivacyPolicy } from "@threahq/types"
import { useSetScratchpadAgent, useUpdateCompanionMode, useUpdateToolPolicy } from "@/hooks/use-streams"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { useActiveBotPresence, useEligibleAgentBots, type AgentBot } from "@/hooks/use-active-bot-presence"
import {
  AgentSettingsPanel,
  useRecordLastAgentPick,
  type AgentPick,
  type ScratchpadAgent,
} from "./agent-settings-panel"
import { resolveCompanionSelection } from "./companion-agent-select"
import { AgentContextSummary } from "./agent-context-summary"

interface LiveAgentControl {
  handlePick: (pick: AgentPick) => Promise<void>
  busy: boolean
  isOwner: boolean
  bots: AgentBot[] | undefined
  currentBot: AgentBot | null
}

export function useLiveAgentControl(
  workspaceId: string,
  streamId: string,
  agent: ScratchpadAgent,
  createdBy: string | undefined
): LiveAgentControl {
  const { mutateAsync: updateCompanionMode, isPending: companionBusy } = useUpdateCompanionMode(workspaceId, streamId)
  const { mutateAsync: setAgent, isPending: agentBusy } = useSetScratchpadAgent(workspaceId, streamId)
  const currentUser = useCurrentWorkspaceUser(workspaceId)
  const eligibleBots = useEligibleAgentBots(workspaceId)
  const currentBot = useActiveBotPresence(workspaceId, streamId, agent.agentBotId)
  const recordLastPick = useRecordLastAgentPick()

  const isOwner = !!createdBy && createdBy === currentUser?.id
  const botAnswers = agent.agentBotId !== null

  const handlePick = async (pick: AgentPick) => {
    try {
      if (pick.kind === "bot") await setAgent(pick.botId)
      else await updateCompanionMode(pick.companion)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update agent")
      return
    }
    recordLastPick(pick, botAnswers)
  }

  return {
    handlePick,
    busy: companionBusy || agentBusy || (!isOwner && botAnswers),
    isOwner,
    bots: isOwner ? eligibleBots : undefined,
    currentBot,
  }
}

interface LiveAgentSettingsProps {
  workspaceId: string
  streamId: string
  companionMode: CompanionMode
  agentBotId: string | null
  e2e: boolean
}

export function LiveAgentSettings({ workspaceId, streamId, companionMode, agentBotId, e2e }: LiveAgentSettingsProps) {
  const { mutateAsync: updateToolPolicy, isPending: toolBusy } = useUpdateToolPolicy(workspaceId, streamId)
  const personas = useCompanionRoster(workspaceId)
  const { workspaceDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)

  const bootstrap = useCachedStreamBootstrap(workspaceId, streamId, streamHydrationFallback(["stream"]))
  const agent = { companionMode, agentBotId }
  const { handlePick, busy, isOwner, bots, currentBot } = useLiveAgentControl(
    workspaceId,
    streamId,
    agent,
    bootstrap?.stream?.createdBy
  )

  const { selectedPersonaId } = resolveCompanionSelection(personas, bootstrap?.stream?.companionPersonaId)

  const handleToolPolicy = async (next: ToolPrivacyPolicy) => {
    try {
      await updateToolPolicy(next)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update tool access")
    }
  }

  return (
    <AgentSettingsPanel
      agent={agent}
      onPick={handlePick}
      busy={busy}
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
              bots,
              currentBot,
              selectedPersonaId,
              defaultBadges: { workspaceDefaultId: workspaceDefault?.id, personalDefaultId: personalDefault?.id },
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
