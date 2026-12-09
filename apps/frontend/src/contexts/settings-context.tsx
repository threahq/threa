import { createContext, useContext, useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { useCoverClose } from "@/hooks/use-cover-close"
import { SETTINGS_COVER } from "@/lib/covers"
import { LEGACY_SETTINGS_TABS, SETTINGS_TABS, type SettingsTab } from "@threahq/types"

export const SETTINGS_PARAM = "settings"
const SETTING_PARAM = "setting"
export const SETTINGS_BOT_PARAM = "bot"
const LEGACY_WORKSPACE_SETTINGS_PARAM = "ws-settings"
const LEGACY_PROVIDER_PARAM = "provider"
export const STREAM_SETTINGS_PARAM = "stream-settings"
export const STREAM_SETTINGS_SID_PARAM = "sid"
export const SETTINGS_ENTRY_ATTRIBUTE = "data-settings-entry"

export type SettingsScope = "stream" | "you" | "workspace"

export const STREAM_SETTINGS_TABS = ["general", "companion", "members", "connect"] as const
export type StreamSettingsTab = (typeof STREAM_SETTINGS_TABS)[number]

const SETTINGS_WINDOW_COVER = [...SETTINGS_COVER, STREAM_SETTINGS_PARAM, STREAM_SETTINGS_SID_PARAM] as const

export function withoutSettingsWindow(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params)
  for (const param of [...SETTINGS_WINDOW_COVER, LEGACY_WORKSPACE_SETTINGS_PARAM]) next.delete(param)
  return next
}

export interface SettingsLinkHistory {
  state?: SettingsDepthState
}

interface SettingsDepthState {
  settingsDepth: number
}

function settingsDepthOf(state: unknown): number {
  const depth = (state as Partial<SettingsDepthState> | null)?.settingsDepth
  return typeof depth === "number" ? depth : 0
}

interface SettingsContextValue {
  isOpen: boolean
  activeTab: SettingsTab | null
  activeStreamTab: StreamSettingsTab | null
  streamIndex: boolean
  streamId: string | null
  activeSetting: string | null
  landingKey: string
  openSettings: (tab?: SettingsTab, setting?: string) => void
  closeSettings: () => void
  getSettingsUrl: (tab?: SettingsTab, setting?: string) => string
  linkHistory: SettingsLinkHistory
  back: (fallback: string) => void
  getStreamSettingsUrl: (streamId: string | null, tab?: StreamSettingsTab, setting?: string) => string
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

function isSettingsTab(value: string | null): value is SettingsTab {
  return value !== null && (SETTINGS_TABS as readonly string[]).includes(value)
}

function isStreamSettingsTab(value: string | null): value is StreamSettingsTab {
  return value !== null && (STREAM_SETTINGS_TABS as readonly string[]).includes(value)
}

function settingsWindowOpen(params: URLSearchParams): boolean {
  return (
    params.get(SETTINGS_PARAM) !== null ||
    (params.get(STREAM_SETTINGS_PARAM) !== null &&
      (params.get(STREAM_SETTINGS_SID_PARAM) !== null || isStreamSettingsTab(params.get(STREAM_SETTINGS_PARAM))))
  )
}

function withSettings(params: URLSearchParams, tab?: SettingsTab | null, setting?: string): URLSearchParams {
  const next = new URLSearchParams(params)
  next.set(SETTINGS_PARAM, tab ?? "")
  next.delete(STREAM_SETTINGS_PARAM)
  if (setting) next.set(SETTING_PARAM, setting)
  else next.delete(SETTING_PARAM)
  next.delete(SETTINGS_BOT_PARAM)
  return next
}

export function withStreamSettings(
  params: URLSearchParams,
  streamId: string | null,
  tab?: StreamSettingsTab | null,
  setting?: string
): URLSearchParams {
  const next = new URLSearchParams(params)
  next.delete(SETTINGS_PARAM)
  next.delete(SETTINGS_BOT_PARAM)
  next.set(STREAM_SETTINGS_PARAM, tab ?? "")
  if (streamId) next.set(STREAM_SETTINGS_SID_PARAM, streamId)
  else next.delete(STREAM_SETTINGS_SID_PARAM)
  if (setting) next.set(SETTING_PARAM, setting)
  else next.delete(SETTING_PARAM)
  return next
}

interface SettingsProviderProps {
  children: ReactNode
}

export function SettingsProvider({ children }: SettingsProviderProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()

  const settingsParam = searchParams.get(SETTINGS_PARAM)
  const streamParam = searchParams.get(STREAM_SETTINGS_PARAM)
  const streamId = searchParams.get(STREAM_SETTINGS_SID_PARAM)
  const activeTab = isSettingsTab(settingsParam) ? settingsParam : null
  const onStreamPage = settingsParam === null && streamParam !== null
  const activeStreamTab = onStreamPage && isStreamSettingsTab(streamParam) ? streamParam : null
  const streamIndex = onStreamPage && streamId !== null && activeStreamTab === null
  const activeSetting = searchParams.get(SETTING_PARAM)
  const stillOpen = settingsWindowOpen(searchParams)
  const depth = stillOpen ? settingsDepthOf(location.state) : 0
  const [closing, setClosing] = useState(false)
  const isOpen = stillOpen && !closing
  const linkHistory = useMemo<SettingsLinkHistory>(
    () => ({ state: stillOpen ? { settingsDepth: depth + 1 } : undefined }),
    [stillOpen, depth]
  )

  const legacyWorkspaceTab = searchParams.get(LEGACY_WORKSPACE_SETTINGS_PARAM)
  const legacyPersonalTab =
    settingsParam !== null && Object.hasOwn(LEGACY_SETTINGS_TABS.settings, settingsParam) ? settingsParam : null
  useEffect(() => {
    const [legacy, tab]: [Record<string, SettingsTab>, string | null] =
      legacyWorkspaceTab !== null
        ? [LEGACY_SETTINGS_TABS["workspace-settings"], legacyWorkspaceTab]
        : [LEGACY_SETTINGS_TABS.settings, legacyPersonalTab]
    if (tab === null) return
    const next = withSettings(searchParams, Object.hasOwn(legacy, tab) ? legacy[tab] : null)
    next.delete(LEGACY_WORKSPACE_SETTINGS_PARAM)
    next.delete(LEGACY_PROVIDER_PARAM)
    const bot = searchParams.get(SETTINGS_BOT_PARAM)
    if (bot) next.set(SETTINGS_BOT_PARAM, bot)
    setSearchParams(next, { replace: true })
  }, [legacyWorkspaceTab, legacyPersonalTab, searchParams, setSearchParams])

  const openWindowAt = useCallback(
    (next: URLSearchParams) => setSearchParams(next, linkHistory),
    [linkHistory, setSearchParams]
  )

  const openSettings = useCallback(
    (tab?: SettingsTab, setting?: string) => openWindowAt(withSettings(searchParams, tab, setting)),
    [openWindowAt, searchParams]
  )

  const closeCover = useCoverClose(SETTINGS_WINDOW_COVER)
  const closeSettings = useCallback(() => {
    if (depth === 0) return closeCover()
    setClosing(true)
    navigate(-depth)
  }, [depth, closeCover, navigate])
  useEffect(() => {
    if (!closing || depth > 0) return
    if (stillOpen) closeCover()
    else setClosing(false)
  }, [closing, depth, stillOpen, closeCover])

  const back = useCallback(
    (fallback: string) => {
      if (depth > 0) navigate(-1)
      else navigate(fallback, { replace: true, state: location.state })
    },
    [depth, location.state, navigate]
  )

  const getStreamSettingsUrl = useCallback(
    (sid: string | null, tab?: StreamSettingsTab, setting?: string) =>
      `?${withStreamSettings(searchParams, sid, tab, setting).toString()}`,
    [searchParams]
  )

  const getSettingsUrl = useCallback(
    (tab?: SettingsTab, setting?: string) => `?${withSettings(searchParams, tab, setting).toString()}`,
    [searchParams]
  )

  const value = useMemo<SettingsContextValue>(
    () => ({
      isOpen,
      activeTab,
      activeStreamTab,
      streamIndex,
      streamId,
      activeSetting,
      landingKey: location.key,
      openSettings,
      closeSettings,
      getSettingsUrl,
      linkHistory,
      back,
      getStreamSettingsUrl,
    }),
    [
      isOpen,
      activeTab,
      activeStreamTab,
      streamIndex,
      streamId,
      activeSetting,
      location.key,
      openSettings,
      closeSettings,
      getSettingsUrl,
      linkHistory,
      back,
      getStreamSettingsUrl,
    ]
  )

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useOptionalSettings(): SettingsContextValue | null {
  return useContext(SettingsContext)
}

export function useSettings(): SettingsContextValue {
  const context = useContext(SettingsContext)
  if (!context) {
    throw new Error("useSettings must be used within a SettingsProvider")
  }
  return context
}
