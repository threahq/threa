import { cn } from "@/lib/utils"

export type DateTimeFieldDensity = "compact" | "comfortable"

interface DateTimeFieldProps {
  date: string
  time: string
  onDateChange: (next: string) => void
  onTimeChange: (next: string) => void
  minDate?: string
  disabled?: boolean
  autoFocusDate?: boolean
  density?: DateTimeFieldDensity
  gridClassName?: string
}

export function DateTimeField({
  date,
  time,
  onDateChange,
  onTimeChange,
  minDate,
  disabled,
  autoFocusDate,
  density = "comfortable",
  gridClassName,
}: DateTimeFieldProps) {
  const inputClass =
    density === "compact"
      ? "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
      : "w-full rounded-lg border border-input bg-muted/30 px-3 py-4 text-base focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"

  const labelClass = density === "compact" ? "flex flex-col gap-1.5" : "flex flex-col gap-2"

  return (
    <div className={cn("grid grid-cols-2 gap-3", gridClassName)}>
      <label className={labelClass}>
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Date</span>
        <input
          type="date"
          value={date}
          min={minDate}
          autoFocus={autoFocusDate}
          onChange={(e) => onDateChange(e.target.value)}
          disabled={disabled}
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Time</span>
        <input
          type="time"
          value={time}
          onChange={(e) => onTimeChange(e.target.value)}
          disabled={disabled}
          className={inputClass}
        />
      </label>
    </div>
  )
}
