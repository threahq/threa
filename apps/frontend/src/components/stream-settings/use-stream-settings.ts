import { useCallback } from "react"
import { useSearchParams } from "react-router-dom"
import { withStreamSettings, type StreamSettingsTab } from "@/contexts/settings-context"
import { useSettingsLinkHistory } from "@/components/settings/settings-link-history"

export function useStreamSettings() {
  const [searchParams, setSearchParams] = useSearchParams()
  const linkHistory = useSettingsLinkHistory()
  const openStreamSettings = useCallback(
    (sid: string | null, tab?: StreamSettingsTab, setting?: string) => {
      setSearchParams(withStreamSettings(searchParams, sid, tab, setting), linkHistory)
    },
    [searchParams, setSearchParams, linkHistory]
  )
  return { openStreamSettings }
}
