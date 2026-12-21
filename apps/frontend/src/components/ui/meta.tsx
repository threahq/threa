import type { ReactNode } from "react"

import type { LucideIcon } from "@/components/icons"
import { cn } from "@/lib/utils"

interface MetaProps {
  icon: LucideIcon
  children: ReactNode
  className?: string
}

export function Meta({ icon: Icon, children, className }: MetaProps) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground", className)}>
      <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
      {children}
    </span>
  )
}
