export type MediaPermissionErrorKind =
  | "blocked_by_policy"
  | "denied"
  | "no_device"
  | "device_busy"
  | "os_denied"
  | "unknown"

export interface MediaPermissionError {
  kind: MediaPermissionErrorKind
  message: string
}

function nameOf(err: unknown): string {
  return err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : ""
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function classifyMediaError(err: unknown): MediaPermissionError {
  const name = nameOf(err)
  const message = messageOf(err)
  const lower = message.toLowerCase()

  if (name === "NotAllowedError" || name === "SecurityError") {
    if (lower.includes("policy") || lower.includes("disallowed") || lower.includes("feature")) {
      return { kind: "blocked_by_policy", message }
    }
    if (lower.includes("system")) return { kind: "os_denied", message }
    return { kind: "denied", message }
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
    return { kind: "no_device", message }
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return { kind: "device_busy", message }
  }
  return { kind: "unknown", message }
}
