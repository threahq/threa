import type { ReactNode } from "react"
import type { AuthorType } from "@threahq/types"

export interface ActorRowTheme {
  rowAccent: string
  railClassName: string
  nameClassName: string
  badge: ReactNode | null
}

export const ACTOR_ROW_THEME: Record<AuthorType, ActorRowTheme> = {
  user: {
    rowAccent: "",
    railClassName: "",
    nameClassName: "",
    badge: null,
  },
  persona: {
    rowAccent: "bg-gradient-to-r from-primary/[0.06] to-transparent shadow-[inset_3px_0_0_hsl(var(--primary))]",
    railClassName: "border-primary",
    nameClassName: "text-primary",
    badge: null,
  },
  bot: {
    rowAccent: "bg-gradient-to-r from-emerald-500/[0.06] to-transparent shadow-[inset_3px_0_0_hsl(152_69%_41%)]",
    railClassName: "border-[hsl(152_69%_41%)]",
    nameClassName: "text-emerald-600",
    badge: <span className="text-[10px] text-emerald-600/70 font-medium cursor-default">BOT</span>,
  },
  system: {
    rowAccent: "bg-gradient-to-r from-blue-500/[0.04] to-transparent shadow-[inset_3px_0_0_hsl(210_100%_55%)]",
    railClassName: "border-[hsl(210_100%_55%)]",
    nameClassName: "text-blue-500",
    badge: null,
  },
}

export function actorRowTheme(actorType: AuthorType | null | undefined): ActorRowTheme {
  return ACTOR_ROW_THEME[actorType ?? "user"]
}
