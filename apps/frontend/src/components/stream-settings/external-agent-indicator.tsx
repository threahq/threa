import { BotRuntimeStatuses } from "@threahq/types"
import { cn } from "@/lib/utils"
import { SlotEmoji } from "@/components/workspace-emoji"
import { SettingLinkRow } from "@/components/settings/setting-primitives"
import type { ActiveBotPresence } from "@/hooks/use-active-bot-presence"

interface ExternalAgentIndicatorProps {
  agent: ActiveBotPresence
  compact?: boolean
}

export function ExternalAgentIndicator({ agent, compact = false }: ExternalAgentIndicatorProps) {
  const connected =
    agent.presence?.status === BotRuntimeStatuses.AVAILABLE || agent.presence?.status === BotRuntimeStatuses.BUSY

  return (
    <SettingLinkRow
      href={null}
      compact={compact}
      label={
        <span className="inline-flex items-center gap-2">
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", connected ? "bg-emerald-500" : "bg-muted-foreground/40")}
          />
          {agent.bot.avatarEmoji && (
            <>
              <SlotEmoji emoji={agent.bot.avatarEmoji} />{" "}
            </>
          )}
          {agent.bot.name}
        </span>
      }
      description={
        connected
          ? "External agent, connected. It reads and replies to messages here."
          : "External agent, not connected. It reads and replies once its runtime reconnects."
      }
    />
  )
}
