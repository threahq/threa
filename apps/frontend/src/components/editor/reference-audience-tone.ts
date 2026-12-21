import { Eye, Lock } from "@/components/icons"

export const AUDIENCE_TONE = {
  unreachable: {
    icon: Lock,
    text: "text-destructive",
    fill: "bg-destructive",
    surface: "bg-destructive/10",
  },
  reveal: {
    icon: Eye,
    text: "text-sky-600 dark:text-sky-400",
    fill: "bg-sky-600 dark:bg-sky-400",
    surface: "border-sky-600/50 dark:border-sky-400/50",
  },
} as const
