export const INSTALL_PLATFORMS = ["ios", "android", "chromium", "mac-safari", "firefox"] as const
export type InstallPlatform = (typeof INSTALL_PLATFORMS)[number]

export function detectInstallPlatform(userAgent: string, maxTouchPoints: number): InstallPlatform | null {
  const mac = /Macintosh/.test(userAgent)
  if (/iPhone|iPad|iPod/.test(userAgent) || (mac && maxTouchPoints > 1)) return "ios"
  if (/Android/.test(userAgent)) return "android"
  if (/Firefox\//.test(userAgent)) return "firefox"
  if (/Chrome\/|Edg\//.test(userAgent)) return "chromium"
  if (mac && /Safari\//.test(userAgent)) return "mac-safari"
  return null
}
