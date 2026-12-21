import * as React from "react"

import type { LucideIcon } from "@/components/icons"
import { cn } from "@/lib/utils"

const NOTICE_TONE = {
  neutral: "bg-muted/60 text-muted-foreground",
  danger: "bg-destructive/10 text-destructive",
} as const

interface NoticeProps extends React.HTMLAttributes<HTMLDivElement> {
  tone: keyof typeof NOTICE_TONE
  icon?: LucideIcon
}

export function Notice({ tone, icon: Icon, className, children, ...props }: NoticeProps) {
  return (
    <div
      className={cn("flex items-start gap-2 rounded-control px-3 py-2 text-xs", NOTICE_TONE[tone], className)}
      {...props}
    >
      {Icon && <Icon aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
