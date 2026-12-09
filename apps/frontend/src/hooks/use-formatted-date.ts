import { useMemo } from "react"
import { usePreferences } from "@/contexts"
import { formatDisplayDate, formatTime, formatRelativeTime, formatFullDateTime, formatDueDate } from "@/lib/dates"

export function useFormattedDate() {
  const { preferences } = usePreferences()

  return useMemo(
    () => ({
      formatDate: (date: Date) => formatDisplayDate(date, preferences ?? undefined),

      formatTime: (date: Date) => formatTime(date, preferences ?? undefined),

      formatRelative: (date: Date, now?: Date, options?: { terse?: boolean }) =>
        formatRelativeTime(date, now, preferences ?? undefined, options),

      formatDue: (date: Date, now?: Date) => formatDueDate(date, now, preferences ?? undefined),

      formatFull: (date: Date) => formatFullDateTime(date, preferences ?? undefined),
    }),
    [preferences]
  )
}
