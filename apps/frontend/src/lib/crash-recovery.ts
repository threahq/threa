import { isChunkLoadError, runSwRecovery } from "@/lib/sw-recovery"

const RESUME_RECOVERY_WINDOW_MS = 12_000
const RELOAD_COUNT_KEY = "crash-reload-count"
const RELOAD_LAST_KEY = "crash-reload-last"
const RELOAD_COUNT_RESET_MS = 60_000
const MAX_RELOADS = 2

let lastResumeAt = 0

function isIgnorableError(message: string): boolean {
  return (
    message.includes("ResizeObserver loop") ||
    message.startsWith("Script error") ||
    message.includes("AbortError") ||
    message.includes("aborted") ||
    message.includes("Failed to fetch") ||
    message.includes("NetworkError") ||
    message.includes("Load failed")
  )
}

function canReload(): boolean {
  try {
    const last = Number.parseInt(sessionStorage.getItem(RELOAD_LAST_KEY) ?? "0", 10)
    const count =
      Date.now() - last > RELOAD_COUNT_RESET_MS
        ? 0
        : Number.parseInt(sessionStorage.getItem(RELOAD_COUNT_KEY) ?? "0", 10)
    if (count >= MAX_RELOADS) return false
    sessionStorage.setItem(RELOAD_COUNT_KEY, String(count + 1))
    sessionStorage.setItem(RELOAD_LAST_KEY, String(Date.now()))
    return true
  } catch {
    return false
  }
}

function handleError(value: unknown, fallbackMessage: string): void {
  let message = ""
  if (typeof value === "string") message = value
  else if (value && typeof value === "object") {
    const obj = value as { name?: unknown; message?: unknown }
    message = [obj.name, obj.message].filter((part): part is string => typeof part === "string").join(": ")
  }
  message ||= fallbackMessage
  if (isChunkLoadError(value) || isChunkLoadError(message)) {
    void runSwRecovery()
    return
  }
  if (isIgnorableError(message)) return
  if (Date.now() - lastResumeAt > RESUME_RECOVERY_WINDOW_MS) return
  if (!canReload()) return
  window.location.reload()
}

let installed = false
export function installCrashRecovery(): () => void {
  if (installed || typeof window === "undefined") return () => {}
  installed = true

  const markResume = () => {
    lastResumeAt = Date.now()
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) markResume()
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") markResume()
  }
  const onError = (event: ErrorEvent) => {
    handleError(event.error ?? event.message, event.message ?? "")
  }
  const onRejection = (event: PromiseRejectionEvent) => {
    handleError(event.reason, "")
  }

  document.addEventListener("resume", markResume)
  window.addEventListener("pageshow", onPageShow)
  document.addEventListener("visibilitychange", onVisibilityChange)
  window.addEventListener("error", onError)
  window.addEventListener("unhandledrejection", onRejection)

  return () => {
    document.removeEventListener("resume", markResume)
    window.removeEventListener("pageshow", onPageShow)
    document.removeEventListener("visibilitychange", onVisibilityChange)
    window.removeEventListener("error", onError)
    window.removeEventListener("unhandledrejection", onRejection)
    installed = false
  }
}
