import { BotIcon, ChevronDown, Lock, Moon } from "@/components/icons"
import { CompanionModes, type ToolPrivacyCategory } from "@threahq/types"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { BotAvatar } from "@/components/workspace-settings/bot-avatar"
import { useActiveBotPresence } from "@/hooks/use-active-bot-presence"
import type { VirtualStream } from "@/hooks/use-stream-or-draft"
import { PaneSubtitleButton } from "@/components/panes/pane-subtitle-button"
import { AgentStatusDot, agentConnectionLabel } from "./companion-agent-select"
import { DraftAgentSettings } from "./draft-agent-settings"
import { LiveAgentSettings } from "./live-agent-settings"
import { useSessionCommandPickers } from "./use-session-command-pickers"

interface ScratchpadAgentSettingsProps {
  workspaceId: string
  streamId: string
  stream: VirtualStream
  isDraft: boolean
  configuredCategories?: ToolPrivacyCategory[]
}

interface ScratchpadAgentPillProps extends ScratchpadAgentSettingsProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function ScratchpadAgentPill({
  workspaceId,
  streamId,
  stream,
  isDraft,
  configuredCategories,
  open,
  onOpenChange,
}: ScratchpadAgentPillProps) {
  const isEncrypted = !!stream.e2eEnabled
  const agentBot = useActiveBotPresence(workspaceId, streamId, stream.agentBotId)
  const isOn = stream.companionMode === CompanionModes.ON

  let leadingVisual: React.ReactNode
  let modeLabel: string | null
  let interactiveAria: string

  if (agentBot) {
    leadingVisual = (
      <>
        <AgentStatusDot connected={agentBot.connected} />
        <span aria-hidden="true" className="shrink-0">
          <BotAvatar bot={agentBot.bot} workspaceId={workspaceId} size={14} />
        </span>
      </>
    )
    modeLabel = agentBot.bot.name
    interactiveAria = `${agentConnectionLabel(agentBot)}. Click to change the agent.`
  } else if (isEncrypted) {
    leadingVisual = <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    modeLabel = null
    interactiveAria = "End-to-end encrypted. Companion and tool settings."
  } else if (isOn) {
    leadingVisual = <BotIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    modeLabel = "Companion"
    interactiveAria = "Companion is on. Click to change companion mode and tool access."
  } else {
    leadingVisual = <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    modeLabel = "Quiet"
    interactiveAria = "Quiet mode. Click to change companion mode and tool access."
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <PaneSubtitleButton aria-label={interactiveAria}>
          {leadingVisual}
          {modeLabel && <span className="max-w-32 truncate">{modeLabel}</span>}
          <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </PaneSubtitleButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <ScratchpadAgentSettings
          workspaceId={workspaceId}
          streamId={streamId}
          stream={stream}
          isDraft={isDraft}
          configuredCategories={configuredCategories}
        />
      </PopoverContent>
    </Popover>
  )
}

export function ScratchpadAgentSettings({
  workspaceId,
  streamId,
  stream,
  isDraft,
  configuredCategories,
}: ScratchpadAgentSettingsProps) {
  const agentBotId = stream.agentBotId ?? null
  const sessionCommands = useSessionCommandPickers(workspaceId, streamId, {
    agentBotId,
    agentModel: stream.agentModel ?? null,
  })
  return isDraft ? (
    <DraftAgentSettings
      workspaceId={workspaceId}
      draftId={streamId}
      allowedToolCategories={stream.allowedToolCategories ?? null}
      configuredCategories={configuredCategories}
      thinking={sessionCommands.thinking}
    />
  ) : (
    <LiveAgentSettings
      workspaceId={workspaceId}
      streamId={streamId}
      companionMode={stream.companionMode}
      agentBotId={agentBotId}
      e2e={!!stream.e2eEnabled}
      sessionCommands={sessionCommands}
    />
  )
}
