import type { ReactNode } from "react"
import { BotIcon } from "@/components/icons"
import type { AuthorType } from "@threahq/types"

export interface ActorRowTheme {
  rowAccent: string
  nameClassName: string
  badge: ReactNode | null
}

export const ACTOR_ROW_THEME: Record<AuthorType, ActorRowTheme> = {
  user: {
    rowAccent: "",
    nameClassName: "",
    badge: null,
  },
  persona: {
    rowAccent: "bg-gold/[0.055]",
    nameClassName: "",
    badge: null,
  },
  bot: {
    rowAccent: "",
    nameClassName: "",
    badge: <BotIcon role="img" aria-label="Bot" className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" />,
  },
  system: {
    rowAccent: "",
    nameClassName: "",
    badge: null,
  },
}

export function actorRowTheme(actorType: AuthorType | null | undefined): ActorRowTheme {
  return ACTOR_ROW_THEME[actorType ?? "user"]
}
