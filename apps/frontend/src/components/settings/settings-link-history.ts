import { useOptionalSettings, type SettingsLinkHistory } from "@/contexts/settings-context"

export type { SettingsLinkHistory }

const OUTSIDE_WINDOW: SettingsLinkHistory = {}

export function useSettingsLinkHistory(): SettingsLinkHistory {
  return useOptionalSettings()?.linkHistory ?? OUTSIDE_WINDOW
}
