import { getPersonaAvatarUrl, type PersonaListItem } from "@threahq/types"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { AriadneIcon } from "@/components/ariadne-icon"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { cn } from "@/lib/utils"
import { AvatarFallbackText } from "@/components/workspace-emoji"

const ARIADNE_SLUG = "ariadne"

type AvatarSize = "xs" | "sm" | "md" | "lg"

const SIZE_CONFIG: Record<AvatarSize, { avatar: string; icon: "xs" | "sm" | "md"; text: string; border: string }> = {
  xs: {
    avatar: "h-5 w-5 rounded-[5px]",
    icon: "xs",
    text: "text-[9px]",
    border: "shadow-[inset_0_0_0_1px_hsl(var(--primary))]",
  },
  sm: { avatar: "h-7 w-7", icon: "xs", text: "text-xs", border: "shadow-[inset_0_0_0_1px_hsl(var(--primary))]" },
  md: {
    avatar: "h-8 w-8 rounded-[8px]",
    icon: "sm",
    text: "text-sm",
    border: "shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]",
  },
  lg: {
    avatar: "h-9 w-9 rounded-[10px]",
    icon: "md",
    text: "text-base",
    border: "shadow-[inset_0_0_0_2px_hsl(var(--primary))]",
  },
}

interface PersonaAvatarProps {
  slug?: string
  avatarUrl?: string
  fallback: string
  size?: AvatarSize
  className?: string
}

export function PersonaAvatar({ slug, avatarUrl, fallback, size = "md", className }: PersonaAvatarProps) {
  const config = SIZE_CONFIG[size]
  const isAriadne = slug === ARIADNE_SLUG

  return (
    <Avatar className={cn(config.avatar, "shrink-0", className)}>
      {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
      <AvatarFallback className={cn("bg-card text-primary", config.text, config.border)}>
        {isAriadne ? <AriadneIcon size={config.icon} /> : <AvatarFallbackText>{fallback}</AvatarFallbackText>}
      </AvatarFallback>
    </Avatar>
  )
}

interface PersonaListAvatarProps {
  workspaceId: string
  persona: Pick<PersonaListItem, "slug" | "name" | "avatarEmoji" | "avatarUrl">
  size?: AvatarSize
  className?: string
}

export function PersonaListAvatar({ workspaceId, persona, size = "md", className }: PersonaListAvatarProps) {
  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const fallback =
    (persona.avatarEmoji && (toEmoji(persona.avatarEmoji) ?? persona.avatarEmoji)) || persona.name.charAt(0)
  return (
    <PersonaAvatar
      slug={persona.slug}
      avatarUrl={getPersonaAvatarUrl(workspaceId, persona.avatarUrl, 64)}
      fallback={fallback}
      size={size}
      className={className}
    />
  )
}
