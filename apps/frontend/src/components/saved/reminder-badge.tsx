import { useEffect, useState } from "react"
import { Bell, BellOff } from "@/components/icons"
import { cn } from "@/lib/utils"
import { formatFutureTime } from "@/lib/dates"
import { usePreferences } from "@/contexts"

interface ReminderBadgeProps {
  remindAt: string | null
  reminderSentAt: string | null
  className?: string
}

export function ReminderBadge({ remindAt, reminderSentAt, className }: ReminderBadgeProps) {
  const [, forceTick] = useState(0)
  const { preferences } = usePreferences()

  useEffect(() => {
    if (!remindAt || reminderSentAt) return
    const interval = setInterval(() => forceTick((n) => n + 1), 30_000)
    return () => clearInterval(interval)
  }, [remindAt, reminderSentAt])

  if (reminderSentAt) {
    return (
      <span
        className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground/80", className)}
        title="Reminder already delivered"
      >
        <BellOff className="h-3 w-3" />
        reminded
      </span>
    )
  }

  if (!remindAt) return null

  const date = new Date(remindAt)
  const label = formatFutureTime(date, new Date(), preferences ?? undefined)

  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}
      // eslint-disable-next-line threa/dates-via-lib-dates -- frozen: formatFullDateTime would change the tooltip text (deferred)
      title={date.toLocaleString()}
    >
      <Bell className="h-3 w-3" />
      {label}
    </span>
  )
}
