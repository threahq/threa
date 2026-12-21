import { getBotAvatarUrl } from "@threahq/types"
import { BotIcon } from "@/components/icons"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { WorkspaceEmoji } from "@/components/workspace-emoji"

interface BotAvatarProps {
  bot: { avatarUrl?: string | null; avatarEmoji?: string | null; name: string }
  workspaceId: string
  size?: number
}

export function BotAvatar({ bot, workspaceId, size = 36 }: BotAvatarProps) {
  const avatarUrl = getBotAvatarUrl(workspaceId, bot.avatarUrl, size > 64 ? 256 : 64)

  return (
    <Avatar kind="agent" style={{ width: size, height: size }}>
      {avatarUrl && <AvatarImage src={avatarUrl} alt={bot.name} />}
      <AvatarFallback className="bg-emerald-500/10">
        {bot.avatarEmoji ? (
          <span style={{ fontSize: size * 0.5 }}>
            <WorkspaceEmoji workspaceId={workspaceId} emoji={bot.avatarEmoji} />
          </span>
        ) : (
          <BotIcon className="text-emerald-600" style={{ width: size * 0.45, height: size * 0.45 }} />
        )}
      </AvatarFallback>
    </Avatar>
  )
}
