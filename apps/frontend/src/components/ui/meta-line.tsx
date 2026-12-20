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

/**
 * Secondary facts laid out with a gap instead of separator glyphs. Falsy parts are skipped. The space between
 * parts is not rendered inside the flex row but keeps copied text and text matchers readable. `truncate` keeps
 * one line and lets the last part ellipsize.
 */
export function MetaLine({ parts, truncate = false, className }: MetaLineProps) {
  const shown = parts.filter(isShown)
  return (
    <span
      className={cn(
        truncate
          ? "flex min-w-0 items-center gap-x-2 overflow-hidden whitespace-nowrap"
          : "inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5",
        className
      )}
    >
      {shown.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className={cn(truncate && (i === shown.length - 1 ? "min-w-0 truncate" : "shrink-0"))}>{part}</span>
        </Fragment>
      ))}
    </span>
  )
}
