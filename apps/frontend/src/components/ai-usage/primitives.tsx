import { useId } from "react"
import { Info } from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export function SectionLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("text-xs font-medium text-muted-foreground", className)}>{children}</span>
}

export function UsageSection({
  title,
  note,
  aside,
  children,
}: {
  title: string
  note?: React.ReactNode
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="space-y-1">
        <h2 id={headingId} className="text-base font-medium">
          {title}
        </h2>
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        {aside}
      </div>
      {children}
    </section>
  )
}

export function Stat({
  label,
  value,
  hint,
  info,
}: {
  label: string
  value: React.ReactNode
  hint?: React.ReactNode
  info?: React.ReactNode
}) {
  return (
    <div className="min-w-0 space-y-1">
      <SectionLabel>
        {label}
        {info && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="ml-1 inline-flex rounded-inline align-middle text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="How this is calculated"
              >
                <Info className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" align="start" className="max-w-xs text-xs font-normal leading-relaxed">
              {info}
            </TooltipContent>
          </Tooltip>
        )}
      </SectionLabel>
      <div className="text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}
