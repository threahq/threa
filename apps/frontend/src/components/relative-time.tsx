import { memo, useState, useEffect } from "react"
import { LazyTooltip } from "@/components/ui/lazy-overlay"
import { TooltipContent } from "@/components/ui/tooltip"
import { useFormattedDate } from "@/hooks"

interface RelativeTimeProps {
  date: Date | string | null | undefined
  className?: string
  /**
   * Use the terse formatter ("now", "2m ago", "5h ago", "yesterday")
   * instead of the default verbose one ("yesterday 14:30", "Monday 2:30 PM").
   * Preferred for compact surfaces like thread cards and activity feeds.
   */
  terse?: boolean
  /** Format as a due date ("Due tomorrow 17:00", "Overdue since Dec 7 17:00") instead. */
  due?: boolean
}

export const RelativeTime = memo(function RelativeTime({ date, className, terse, due }: RelativeTimeProps) {
  const [, setTick] = useState(0)
  const { formatRelative, formatDue } = useFormattedDate()

  // Update every minute to keep relative times fresh
  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 60_000)
    return () => clearInterval(interval)
  }, [])

  if (!date) {
    return <span className={className}>--</span>
  }

  const dateObj = date instanceof Date ? date : new Date(date)
  const isValid = dateObj instanceof Date && !isNaN(dateObj.getTime())

  if (!isValid) {
    return <span className={className}>--</span>
  }

  const relative = due ? formatDue(dateObj) : formatRelative(dateObj, undefined, terse ? { terse: true } : undefined)

  return (
    <LazyTooltip delayDuration={300} trigger={<span className={className}>{relative}</span>}>
      <TooltipContent>
        <FullDateTime date={dateObj} />
      </TooltipContent>
    </LazyTooltip>
  )
})

/** Rendered only while the tooltip is open, so a list of times formats none of them up front. */
function FullDateTime({ date }: { date: Date }) {
  const { formatFull } = useFormattedDate()
  return <p>{formatFull(date)}</p>
}
