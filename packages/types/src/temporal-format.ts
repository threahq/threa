import type { DateFormat, TimeFormat } from "./preferences"

export function formatTime(date: Date, timezone: string, format: TimeFormat): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: format === "12h",
  }

  return new Intl.DateTimeFormat("en-US", options).format(date)
}

export function formatDate(date: Date, timezone: string, format: DateFormat): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }

  const formatter = new Intl.DateTimeFormat("en-US", options)
  const parts = formatter.formatToParts(date)

  const year = parts.find((p) => p.type === "year")?.value ?? ""
  const month = parts.find((p) => p.type === "month")?.value ?? ""
  const day = parts.find((p) => p.type === "day")?.value ?? ""

  switch (format) {
    case "YYYY-MM-DD":
      return `${year}-${month}-${day}`
    case "DD/MM/YYYY":
      return `${day}/${month}/${year}`
    case "MM/DD/YYYY":
      return `${month}/${day}/${year}`
    default:
      return `${year}-${month}-${day}`
  }
}

export function getDateKey(date: Date, timezone: string): string {
  return formatDate(date, timezone, "YYYY-MM-DD")
}
