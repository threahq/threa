import type { ReactNode } from "react"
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
    badge: <span className="text-[11px] font-normal text-muted-foreground cursor-default">bot</span>,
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
