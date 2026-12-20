import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { toast } from "sonner"
import {
  ARIADNE_PERSONA_SLUG,
  CompanionModes,
  StreamTypes,
  type CompanionMode,
  type ToolPrivacyPolicy,
} from "@threahq/types"
import { useSetScratchpadAgent, useUpdateCompanionMode, useUpdateToolPolicy } from "@/hooks/use-streams"
import { inviteActorToStream, isActorInvited } from "@/hooks/use-e2e-actors"
import { streamKeyOwner, warnInvitedUnwrapped } from "@/lib/crypto/stream-key-roll"
import { getE2eSessionState } from "@/stores/e2e-session-store"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import {
  defaultModelForPickedBot,
  useActiveBotPresence,
  useEligibleAgentBots,
  type AgentBot,
} from "@/hooks/use-active-bot-presence"
import {
  AgentSettingsPanel,
  answererName,
  repliesValueOf,
  useRecordLastAgentPick,
  type AgentPick,
  type ScratchpadAgent,
} from "./agent-settings-panel"
import { resolveCompanionSelection, type CompanionPersona } from "./companion-agent-select"
import { AgentContextSummary } from "./agent-context-summary"
import { toolsValue } from "./agent-context"
import type { SessionCommandPickers } from "./use-session-command-pickers"

interface LiveAgentControl {
  handlePick: (pick: AgentPick) => Promise<void>
  busy: boolean
  isOwner: boolean
  personas: CompanionPersona[]
  bots: AgentBot[] | undefined
  currentBot: AgentBot | null
}

export function useLiveAgentControl(
  workspaceId: string,
  streamId: string,
  agent: ScratchpadAgent,
  createdBy: string | undefined,
  encryption: { enclaveMissing: boolean } | null
): LiveAgentControl {
  const { mutateAsync: updateCompanionMode, isPending: companionBusy } = useUpdateCompanionMode(workspaceId, streamId)
  const { mutateAsync: setAgent, isPending: agentBusy } = useSetScratchpadAgent(workspaceId, streamId)
  const queryClient = useQueryClient()
  const [inviting, setInviting] = useState(false)
  const currentUser = useCurrentWorkspaceUser(workspaceId)
  const roster = useCompanionRoster(workspaceId)
  const eligibleBots = useEligibleAgentBots(workspaceId)
  const currentBot = useActiveBotPresence(workspaceId, streamId, agent.agentBotId)
  const recordLastPick = useRecordLastAgentPick()
  const preferences = usePreferencesOptional()?.preferences

  const isOwner = !!createdBy && createdBy === currentUser?.id
  const botAnswers = agent.agentBotId !== null

  const inviteEnclave = async () => {
    const owner = currentUser ? streamKeyOwner(getE2eSessionState(workspaceId, currentUser.id)) : null
    setInviting(true)
    try {
      const result = await inviteActorToStream({ workspaceId, streamId, kind: "enclave", queryClient, owner })
      if (result === "invited-unwrapped") warnInvitedUnwrapped("enclave")
    } finally {
      setInviting(false)
    }
  }

  const handlePick = async (pick: AgentPick) => {
    try {
      if (pick.kind === "bot") {
        await setAgent({ botId: pick.botId, model: defaultModelForPickedBot(preferences, pick.botId) })
      } else {
        if (pick.companion.companionMode === CompanionModes.ON && isOwner && encryption?.enclaveMissing) {
          await inviteEnclave()
        }
        await updateCompanionMode(pick.companion)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update agent")
      return
    }
    recordLastPick(pick, botAnswers)
  }

  return {
    handlePick,
    busy: companionBusy || agentBusy || inviting || (!isOwner && botAnswers),
    isOwner,
    personas: encryption ? roster.filter((persona) => persona.slug === ARIADNE_PERSONA_SLUG) : roster,
    bots: isOwner ? eligibleBots : undefined,
    currentBot,
  }
}

function useLiveAgent(workspaceId: string, streamId: string, agent: ScratchpadAgent, e2e: boolean) {
  const bootstrap = useCachedStreamBootstrap(workspaceId, streamId, streamHydrationFallback(["stream"]))
  const control = useLiveAgentControl(
    workspaceId,
    streamId,
    agent,
    bootstrap?.stream?.createdBy,
    e2e ? { enclaveMissing: !isActorInvited(bootstrap?.stream, "enclave") } : null
  )
  const selection = resolveCompanionSelection(control.personas, bootstrap?.stream?.companionPersonaId)
  return { bootstrap, control, selection }
}

export interface LiveAgentSummary {
  busy: boolean
  agentName: string | undefined
  replies: CompanionMode
  tools: { value: string | undefined; setting: "stream-tools" | "stream-agent-context" } | null
}

export function useLiveAgentSummary(
  workspaceId: string,
  streamId: string,
  agent: ScratchpadAgent,
  e2e: boolean
): LiveAgentSummary {
  const { bootstrap, control, selection } = useLiveAgent(workspaceId, streamId, agent, e2e)
  const botAnswers = agent.agentBotId !== null
  return {
    busy: control.busy,
    agentName: answererName(agent, control.currentBot, control.personas, selection.companionName),
    replies: repliesValueOf(agent),
    tools: botAnswers
      ? null
      : {
          value: bootstrap ? toolsValue(bootstrap.allowedToolCategories ?? null) : undefined,
          setting: control.isOwner ? "stream-tools" : "stream-agent-context",
        },
  }
}

interface LiveAgentSettingsProps {
  workspaceId: string
  streamId: string
  companionMode: CompanionMode
  agentBotId: string | null
  e2e: boolean
  sessionCommands: SessionCommandPickers
}

export function LiveAgentSettings({
  workspaceId,
  streamId,
  companionMode,
  agentBotId,
  e2e,
  sessionCommands,
}: LiveAgentSettingsProps) {
  const { mutateAsync: updateToolPolicy, isPending: toolBusy } = useUpdateToolPolicy(workspaceId, streamId)
  const { workspaceDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)

  const agent = { companionMode, agentBotId }
  const {
    bootstrap,
    control: { handlePick, busy, isOwner, personas, bots, currentBot },
    selection: { selectedPersonaId },
  } = useLiveAgent(workspaceId, streamId, agent, e2e)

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
      sessionCommands={sessionCommands}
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
      personaPicker={{
        workspaceId,
        personas,
        bots,
        currentBot,
        selectedPersonaId,
        defaultBadges: { workspaceDefaultId: workspaceDefault?.id, personalDefaultId: personalDefault?.id },
      }}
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
