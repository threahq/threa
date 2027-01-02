import { Fragment, type ComponentProps, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { NOTE_TEXT } from "./section"

export const CARD_CLASS = "rounded-lg border bg-card"

export const ROW_PADDING = "py-3"

export const RULED_ROWS = "divide-y divide-border border-y border-border"

export function RowList({ className, ...props }: ComponentProps<"ul">) {
  return <ul className={cn(RULED_ROWS, className)} {...props} />
}

export function RowText({ title, meta, badges }: { title: ReactNode; meta?: ReactNode; badges?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
        {badges}
      </div>
      {meta ? <div className={cn("min-w-0 truncate text-muted-foreground", NOTE_TEXT)}>{meta}</div> : null}
    </div>
  )
}

export function MetaLine({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter((part) => part !== null && part !== undefined && part !== false && part !== "")
  return (
    <span>
      {shown.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className={i > 0 ? "ml-1" : undefined}>{part}</span>
        </Fragment>
      ))}
    </span>
  )
}

export function LinkRow({ to, children }: { to: string; children: ReactNode }) {
  return (
    <li>
      <Link
        to={to}
        className={cn(
          "group -mx-2 flex min-h-14 items-center gap-4 rounded-md px-2 transition-colors hover:bg-muted/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          ROW_PADDING
        )}
      >
        {children}
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
        />
      </Link>
    </li>
  )
}

export function ListPlaceholder({ children }: { children: ReactNode }) {
  return <p className="py-3 text-sm text-muted-foreground">{children}</p>
}
