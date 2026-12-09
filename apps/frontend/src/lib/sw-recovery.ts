const ATTEMPTS_KEY = "sw-recovery-attempts"
const LAST_ATTEMPT_KEY = "sw-recovery-last"
const MAX_ATTEMPTS = 2

export function isChunkLoadError(error: unknown): boolean {
  let message = ""
  if (error instanceof Error) message = error.message
  else if (typeof error === "string") message = error
  if (!message) return false
  return (
    message.includes("Failed to fetch dynamically imported module") ||
    message.includes("error loading dynamically imported module") ||
    message.includes("Importing a module script failed")
  )
}

export function chunkUrlFromError(error: unknown): string | null {
  let message = ""
  if (error instanceof Error) message = error.message
  else if (typeof error === "string") message = error
  if (!message) return null
  const match = message.match(/https?:\/\/[^\s"')]+\.(?:m?js|css)/)
  return match ? match[0] : null
}

export async function runSwRecovery(options?: { force?: boolean; bustUrls?: string[] }): Promise<boolean> {
  if (!options?.force) {
    try {
      const attempts = Number.parseInt(sessionStorage.getItem(ATTEMPTS_KEY) ?? "0", 10)
      if (attempts >= MAX_ATTEMPTS) return false
      sessionStorage.setItem(ATTEMPTS_KEY, String(attempts + 1))
      sessionStorage.setItem(LAST_ATTEMPT_KEY, String(Date.now()))
    } catch {
      return false
    }
    window.location.reload()
    return true
  }

  if ("serviceWorker" in navigator) {
    await navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {})
  }
  if ("caches" in window) {
    await caches
      .keys()
      .then((names) => Promise.all(names.map((n) => caches.delete(n))))
      .catch(() => {})
  }
  const bustUrls = new Set(["/index.html", ...(options.bustUrls ?? [])])
  await Promise.all(
    [...bustUrls].map((url) => fetch(url, { cache: "reload", signal: AbortSignal.timeout(10_000) }).catch(() => {}))
  )
  window.location.reload()
  return true
}
