import { Fragment, type ReactNode } from "react"
import { cn } from "@/lib/utils"

interface MetaLineProps {
  parts: ReactNode[]
  truncate?: boolean
  className?: string
}

function isShown(part: ReactNode): boolean {
  return part !== null && part !== undefined && part !== false && part !== ""
}

export function MetaLine({ parts, truncate = false, className }: MetaLineProps) {
  const shown = parts.filter(isShown)
  if (truncate) {
    return (
      <span className={cn("block min-w-0 truncate", className)}>
        {shown.map((part, i) => (
          <Fragment key={i}>
            {i > 0 && " "}
            <span className={cn(i > 0 && "ml-1")}>{part}</span>
          </Fragment>
        ))}
      </span>
    )
  }
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5", className)}>
      {shown.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span>{part}</span>
        </Fragment>
      ))}
    </span>
  )
}
