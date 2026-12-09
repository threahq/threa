export function isValidIanaTimezone(timezone: string): boolean {
  if (!timezone || timezone.length > 64) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone })
    return true
  } catch {
    return false
  }
}
