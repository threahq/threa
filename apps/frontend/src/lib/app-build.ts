declare const __APP_VERSION__: string
declare const __APP_BUILT_AT__: string
declare const __APP_BUILD_ID__: string

export function currentAppVersion(): string | null {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : null
}

export function currentAppBuiltAt(): string | null {
  return typeof __APP_BUILT_AT__ === "string" ? __APP_BUILT_AT__ : null
}

export function currentAppBuildId(): string | null {
  return typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : null
}

export function currentAppInstalledAt(now: Date = new Date()): Date | null {
  const buildId = currentAppBuildId()
  if (!buildId) return null

  try {
    const key = `app-build-installed-at:${buildId}`
    const stored = localStorage.getItem(key)
    if (stored) {
      const parsed = new Date(stored)
      if (!Number.isNaN(parsed.getTime())) return parsed
    }
    localStorage.setItem(key, now.toISOString())
    return now
  } catch {
    return null
  }
}
