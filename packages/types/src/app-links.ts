import { SETTINGS_TABS, type SettingsTab } from "./preferences"

export const APP_LINK_PAGES = [
  "activity",
  "agenda",
  "board",
  "drafts",
  "files",
  "labels",
  "memory",
  "saved",
  "scheduled",
  "search",
  "streams",
  "app-status",
] as const
export type AppLinkPage = (typeof APP_LINK_PAGES)[number]

export type AppLinkDestination = { kind: "page"; page: AppLinkPage } | { kind: "settings"; tab: SettingsTab }

export const APP_LINK_SETTINGS_TABS = SETTINGS_TABS.filter((tab) => tab !== "workspace-ai" && tab !== "early-access")

export const LEGACY_SETTINGS_TABS = {
  settings: {
    dictation: "voice",
    calls: "voice",
    schedule: "datetime",
    accessibility: "appearance",
    diagnostics: "privacy",
  },
  "workspace-settings": {
    general: "workspace",
    schedule: "workspace-defaults",
    statuses: "workspace-defaults",
    dictation: "workspace-defaults",
    users: "members",
    members: "members",
    personas: "workspace-ai",
    "ai-agents": "workspace-ai",
    integrations: "integrations",
    bots: "bots",
    "api-keys": "developer",
    "feature-flags": "early-access",
  },
} as const satisfies Record<"settings" | "workspace-settings", Record<string, SettingsTab>>

export const APP_LINK_SCHEME = "app:"

export const APP_LINK_GO_ROUTE = "/go"

export const APP_LINK_WORKSPACE_PARAM = "workspace"

function isOneOf<T extends string>(values: readonly T[], value: string | undefined): value is T {
  return value !== undefined && (values as readonly string[]).includes(value)
}

export function parseAppLinkHref(href: string): AppLinkDestination | null {
  if (!href.startsWith(APP_LINK_SCHEME)) return null
  const [head, tab, ...rest] = href.slice(APP_LINK_SCHEME.length).split("/")
  if (rest.length > 0) return null
  if ((head === "settings" || head === "workspace-settings") && tab !== undefined) {
    const legacy: Record<string, SettingsTab> = LEGACY_SETTINGS_TABS[head]
    let resolved: string | undefined
    if (Object.hasOwn(legacy, tab)) resolved = legacy[tab]
    else if (head === "settings") resolved = tab
    return isOneOf(APP_LINK_SETTINGS_TABS, resolved) ? { kind: "settings", tab: resolved } : null
  }
  return tab === undefined && isOneOf(APP_LINK_PAGES, head) ? { kind: "page", page: head } : null
}
