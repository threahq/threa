import { cn } from "@/lib/utils"

const DOT_FILL = {
  unread: "bg-primary",
  agent: "bg-gold",
  live: "bg-gold",
} as const

interface DotProps {
  kind: keyof typeof DOT_FILL
  label?: string
  className?: string
}

export function Dot({ kind, label, className }: DotProps) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", DOT_FILL[kind], className)}
    />
  )
}
