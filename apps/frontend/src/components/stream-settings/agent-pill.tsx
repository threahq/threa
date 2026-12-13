import { ChevronDown, Lock, Moon, Sparkles } from "lucide-react"
import { CompanionModes, type ToolPrivacyCategory } from "@threahq/types"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { BotAvatar } from "@/components/workspace-settings/bot-avatar"
import { useActiveBotPresence } from "@/hooks/use-active-bot-presence"
import type { VirtualStream } from "@/hooks/use-stream-or-draft"
import { cn } from "@/lib/utils"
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
  let modeLabel: string
  let pillVariant: string
  let hoverVariant: string
  let interactiveAria: string
  let iconOnly = false

  if (agentBot) {
    leadingVisual = (
      <>
        <AgentStatusDot connected={agentBot.connected} />
        <span aria-hidden="true">
          <BotAvatar bot={agentBot.bot} workspaceId={workspaceId} size={14} />
        </span>
      </>
    )
    modeLabel = agentBot.bot.name
    pillVariant = "border-border bg-secondary text-foreground"
    hoverVariant = "hover:bg-accent"
    interactiveAria = `${agentConnectionLabel(agentBot)}. Click to change the agent.`
  } else if (isEncrypted) {
    leadingVisual = <Lock className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
    modeLabel = "Encrypted"
    pillVariant = "border-border bg-secondary text-foreground"
    hoverVariant = "hover:bg-accent"
    interactiveAria = "End-to-end encrypted. Companion and tool settings."
    iconOnly = true
  } else if (isOn) {
    leadingVisual = <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
    modeLabel = "Companion"
    pillVariant = "border-primary/30 bg-primary/5 text-foreground"
    hoverVariant = "hover:bg-primary/10"
    interactiveAria = "Companion is on. Click to change companion mode and tool access."
  } else {
    leadingVisual = <Moon className="h-3 w-3" aria-hidden="true" />
    modeLabel = "Quiet"
    pillVariant = "border-border bg-secondary text-muted-foreground"
    hoverVariant = "hover:bg-accent hover:text-foreground"
    interactiveAria = "Quiet mode. Click to change companion mode and tool access."
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={interactiveAria}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded-full border py-0.5 text-xs font-semibold",
            iconOnly ? "px-1.5" : "px-2.5",
            pillVariant,
            "cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            hoverVariant
          )}
        >
          {leadingVisual}
          {!iconOnly && (
            <>
              <span className="max-w-32 truncate">{modeLabel}</span>
              <ChevronDown className="h-3 w-3 -mr-0.5 shrink-0 opacity-60" aria-hidden="true" />
            </>
          )}
        </button>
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
    isDraft,
    agentBotId,
    draftAgentModel: stream.agentModel ?? null,
  })
  return isDraft ? (
    <DraftAgentSettings
      workspaceId={workspaceId}
      draftId={streamId}
      companionMode={stream.companionMode}
      agentBotId={agentBotId}
      allowedToolCategories={stream.allowedToolCategories ?? null}
      configuredCategories={configuredCategories}
      sessionCommands={sessionCommands}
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
