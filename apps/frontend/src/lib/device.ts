import { MAX_OPEN_DOC_IDS, type DeviceContext, type DeviceOs } from "@threahq/types"
import { deviceTimezone } from "@/lib/dates"
import { isMobileViewport } from "@/hooks/use-mobile"

export interface DeviceSignals {
  mobileLayout: boolean
  installed: boolean
  platform: string
  userAgent: string
  maxTouchPoints: number
}

export function isStandaloneApp(): boolean {
  const navigatorWithStandalone = navigator as Navigator & { standalone?: boolean }
  return (
    navigatorWithStandalone.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true
  )
}

export function readDeviceSignals(): DeviceSignals {
  return {
    mobileLayout: isMobileViewport(),
    installed: isStandaloneApp(),
    platform: navigator.platform ?? "",
    userAgent: navigator.userAgent ?? "",
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  }
}

function osFromSignals({ platform, userAgent, maxTouchPoints }: DeviceSignals): DeviceOs {
  if (/Android/.test(userAgent)) return "android"
  if (/iPhone|iPod|iPad/.test(platform) || /iPhone|iPod|iPad/.test(userAgent)) return "ios"
  if (/Mac/.test(platform) && maxTouchPoints > 1) return "ios"
  if (/CrOS/.test(userAgent)) return "chromeos"
  if (/Mac/.test(platform) || /Macintosh/.test(userAgent)) return "macos"
  if (/Win/.test(platform) || /Windows/.test(userAgent)) return "windows"
  if (/Linux|X11/.test(platform) || /Linux|X11/.test(userAgent)) return "linux"
  return "other"
}

export function describeDevice(signals: DeviceSignals): Omit<DeviceContext, "openDocIds"> {
  return {
    layout: signals.mobileLayout ? "mobile" : "desktop",
    os: osFromSignals(signals),
    installed: signals.installed,
  }
}

interface HeartbeatInput {
  focused: boolean
  interacted: boolean
  shareDeviceWithAgents: boolean
  openDocIds: string[]
}

export function buildHeartbeatPayload({ focused, interacted, shareDeviceWithAgents, openDocIds }: HeartbeatInput) {
  return {
    focused,
    interacted,
    timezone: deviceTimezone(),
    ...(shareDeviceWithAgents
      ? {
          device: {
            ...describeDevice(readDeviceSignals()),
            openDocIds: openDocIds.slice(-MAX_OPEN_DOC_IDS),
          } satisfies DeviceContext,
        }
      : {}),
  }
}
