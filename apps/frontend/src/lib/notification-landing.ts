import { isSameOriginPath, takeNotificationTarget, type NotificationTarget } from "./notification-target-storage"
import { setNotificationIntent } from "./notification-intent"

export interface NotificationLandingDeps {
  navigate: (url: string, options: { replace: boolean }) => unknown
  currentUrl: () => string
  hasHistoryBeneath: () => boolean
}

async function claim(deps: NotificationLandingDeps, fallback: NotificationTarget | undefined): Promise<void> {
  const target = (await takeNotificationTarget()) ?? fallback
  if (!target || !isSameOriginPath(target.url)) return
  const workspaceMatch = /^\/w\/([^/]+)/.exec(target.url)
  if (target.workosUserId && workspaceMatch) {
    setNotificationIntent(workspaceMatch[1], target.workosUserId)
  }
  if (target.url === deps.currentUrl()) return
  const replace = !deps.hasHistoryBeneath()
  await deps.navigate(target.url, { replace })
  if (deps.currentUrl() === target.url) return
  await deps.navigate(target.url, { replace: true })
}

export function createNotificationLanding(
  deps: NotificationLandingDeps
): (fallback?: NotificationTarget) => Promise<void> {
  let landing: Promise<void> = Promise.resolve()
  return (fallback?: NotificationTarget) => {
    const run = () => claim(deps, fallback)
    landing = landing.then(run, run).catch((error: unknown) => {
      console.warn("[notify] Could not land on the tapped notification's destination:", error)
    })
    return landing
  }
}

export function installNotificationLandingResume(land: () => void): () => void {
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") land()
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) land()
  }
  document.addEventListener("visibilitychange", onVisibilityChange)
  window.addEventListener("pageshow", onPageShow)
  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange)
    window.removeEventListener("pageshow", onPageShow)
  }
}
