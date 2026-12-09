import { useMemo } from "react"
import { useOptionalSettings } from "@/contexts/settings-context"
import { tabOfSetting, type SettingId } from "@/components/settings/settings-registry"
import type { SettingsTab } from "@threahq/types"

export type GetSettingsUrl = (tab?: SettingsTab, setting?: string) => string

export function settingHref(getSettingsUrl: GetSettingsUrl, setting: SettingId): string {
  return getSettingsUrl(tabOfSetting(setting) ?? undefined, setting)
}

export function useSettingHref(setting: SettingId): string | null {
  const settings = useOptionalSettings()
  return settings ? settingHref(settings.getSettingsUrl, setting) : null
}

export function useWithSettingsUrl<Context extends { getSettingsUrl?: GetSettingsUrl }>(context: Context): Context {
  const getSettingsUrl = useOptionalSettings()?.getSettingsUrl
  return useMemo(() => (getSettingsUrl ? { ...context, getSettingsUrl } : context), [context, getSettingsUrl])
}
