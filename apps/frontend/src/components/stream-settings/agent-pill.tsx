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

interface ScratchpadAgentPillProps {
  workspaceId: string
  streamId: string
  stream: VirtualStream
  isDraft: boolean
  configuredCategories?: ToolPrivacyCategory[]
}

export function ScratchpadAgentPill({
  workspaceId,
  streamId,
  stream,
  isDraft,
  configuredCategories,
}: ScratchpadAgentPillProps) {
  const isEncrypted = !!stream.e2eEnabled
  const agentBot = useActiveBotPresence(workspaceId, streamId, isEncrypted ? null : stream.agentBotId)
  const isOn = !isEncrypted && !agentBot && stream.companionMode === CompanionModes.ON

  let leadingVisual: React.ReactNode
  let modeLabel: string
  let pillVariant: string
  let hoverVariant: string
  let interactiveAria: string
  let iconOnly = false

  if (isEncrypted) {
    leadingVisual = <Lock className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
    modeLabel = "Encrypted"
    pillVariant = "border-border bg-secondary text-foreground"
    hoverVariant = "hover:bg-accent"
    interactiveAria = "End-to-end encrypted. Companion and tool settings."
    iconOnly = true
  } else if (agentBot) {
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
    <Popover>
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
        {isDraft ? (
          <DraftAgentSettings
            workspaceId={workspaceId}
            draftId={streamId}
            companionMode={stream.companionMode}
            agentBotId={stream.agentBotId ?? null}
            agentModel={stream.agentModel ?? null}
            allowedToolCategories={stream.allowedToolCategories ?? null}
            configuredCategories={configuredCategories}
          />
        ) : (
          <LiveAgentSettings
            workspaceId={workspaceId}
            streamId={streamId}
            companionMode={stream.companionMode}
            agentBotId={stream.agentBotId ?? null}
            e2e={isEncrypted}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}
