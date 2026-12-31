import { createContext, useContext, useEffect, useRef, type MouseEvent, type ReactNode } from "react"
import { StreamTypes, draftStreamScope } from "@threahq/types"
import { useLocation, useMatch, useNavigate, useSearchParams } from "react-router-dom"
import {
  createAsidePanelId,
  isConversationPanel,
  parseAsidePanel,
  parseComposePanel,
  parseComposeDraft,
  parsePersonaTestPanel,
  parseContextPanel,
  parseDraftPanel,
  useCurrentPane,
  usePanel,
} from "@/contexts"
import { useStableCallback } from "@/hooks/use-stable-callback"
import {
  activatePanelTab,
  canonicalPanelLayout,
  closePanelTab,
  formatPanelLayout,
  isPanelOnShow,
  readablePanelParam,
  panelIdsOf,
  replacePanelTab,
  PANEL_PARAM,
  type PanelLayout,
} from "@/lib/panel-tabs"
import { isPagePane, isServerStreamId } from "@/lib/stream-ids"
import { pagePaneAt, pagePathOf } from "@/lib/page-panes"
import { flashPane } from "@/lib/pane-flash"
import { asideHostKey, openAside, type OpenAsideState } from "@/stores/aside-store"
import { getCachedWorkspaceTables, indexStreams } from "@/stores/workspace-store"

export interface StreamPage {
  layout: PanelLayout
  current: string
}

type ParentOf = (streamId: string) => string | null

function openedFrom(id: string, parentOf: ParentOf): string | null {
  return (
    parseComposePanel(id) ??
    parseAsidePanel(id) ??
    parseContextPanel(id)?.streamId ??
    parseDraftPanel(id)?.parentStreamId ??
    parentOf(id)
  )
}

export function streamOfPane(id: string): string | null {
  if (isConversationPanel(id) || isPagePane(id) || parsePersonaTestPanel(id)) return null
  if (parseComposeDraft(id) !== null) return parseComposePanel(id)
  return parseAsidePanel(id) ?? parseContextPanel(id)?.streamId ?? parseDraftPanel(id)?.parentStreamId ?? id
}

function pageOfPane({ current, layout }: StreamPage): string {
  const streamId = streamOfPane(current)
  if (streamId === null || streamId === current) return current
  return panelIdsOf(layout).includes(streamId) ? streamId : current
}

export function panesOpenedFrom(layout: PanelLayout, owner: string, parentOf: ParentOf): string[] {
  return panelIdsOf(layout).filter((id) => {
    const seen = new Set([id])
    for (let up = openedFrom(id, parentOf); up !== null && !seen.has(up); up = openedFrom(up, parentOf)) {
      if (up === owner) return true
      seen.add(up)
    }
    return false
  })
}

export function pickStream(page: StreamPage, streamId: string, parentOf: ParentOf): StreamPage {
  const { layout } = page
  if (panelIdsOf(layout).includes(streamId)) {
    const shown = activatePanelTab(layout, streamId)
    const reachable =
      shown.focused === undefined || shown.focused.includes(streamId) ? shown : { columns: shown.columns }
    return { layout: reachable, current: streamId }
  }
  const replaced = pageOfPane(page)
  const rest = panesOpenedFrom(layout, replaced, parentOf).reduce(closePanelTab, layout)
  return { layout: replacePanelTab(rest, replaced, streamId), current: streamId }
}

function useStreamPicker(workspaceId: string): (streamId: string) => boolean {
  const navigate = useNavigate()
  const location = useLocation()
  const path = useMatch("/w/:workspaceId/s/:streamId")?.params.streamId
  const [searchParams] = useSearchParams()
  const { layout, hasTabs, phone, setCurrentPane, markCurrentPane, showPanes } = usePanel()
  const current = useCurrentPane()
  const pickPane = (streamId: string) => {
    if (phone && (streamId !== path || !isServerStreamId(streamId) || panelIdsOf(layout).length > 1)) return false
    const streams = indexStreams(getCachedWorkspaceTables(workspaceId).streams ?? [])
    const parentOf = (id: string) => streams.get(id)?.parentStreamId ?? null
    if (!path || !isServerStreamId(streamId)) {
      const routePage = path ?? pagePaneAt(location.pathname)
      if (!hasTabs || routePage === null || (!isServerStreamId(streamId) && pagePathOf(streamId) === null)) return false
      showPanes(
        (now) => pickStream({ layout: now, current: current ?? routePage }, streamId, parentOf).layout,
        streamId
      )
      return true
    }
    const page = { layout, current: current ?? path }
    const next = pickStream(page, streamId, parentOf)
    if (formatPanelLayout(next.layout) === formatPanelLayout(layout) && !searchParams.has("m")) {
      setCurrentPane(next.current)
      flashPane(next.current)
      return true
    }
    const params = panelIdsOf(next.layout).includes(path) ? new URLSearchParams(searchParams) : new URLSearchParams()
    params.delete("m")
    const value = formatPanelLayout(canonicalPanelLayout(next.layout, next.current))
    if (value) params.set(PANEL_PARAM, value)
    else params.delete(PANEL_PARAM)
    const query = params.toString()
    const url = `/w/${workspaceId}/s/${next.current}${query ? `?${readablePanelParam(query)}` : ""}`
    if (next.current === path) markCurrentPane(next.current)
    if (url !== `${location.pathname}${location.search}`) navigate(url)
    return true
  }
  const awaitingHost = useRef<OpenAsideState | null>(null)
  useEffect(() => {
    const aside = awaitingHost.current
    awaitingHost.current = null
    if (aside && isPanelOnShow(layout, aside.hostStreamId)) openAside(aside)
  }, [layout])
  return useStableCallback((streamId: string) => {
    awaitingHost.current = null
    const stream = indexStreams(getCachedWorkspaceTables(workspaceId).streams ?? []).get(streamId)
    const hostStreamId = stream?.type === StreamTypes.ASIDE ? stream.parentStreamId : null
    if (hostStreamId === null) return pickPane(streamId)
    const hostHref = `/w/${workspaceId}/s/${hostStreamId}`
    const aside = {
      hostKey: asideHostKey(hostHref),
      hostStreamId,
      asideId: streamId,
      originScope: draftStreamScope(hostStreamId),
    }
    const asidePane = createAsidePanelId(hostStreamId)
    const open = panelIdsOf(layout)
    const asidePlaced = !phone && open.includes(asidePane)
    const hostInView = isPanelOnShow(layout, hostStreamId) && (layout.focused?.includes(hostStreamId) ?? true)
    if (path && (asidePlaced || (hostInView && (!phone || open.length === 1)))) {
      openAside(aside)
      if (asidePlaced) showPanes((now) => activatePanelTab(now, asidePane), asidePane)
      return true
    }
    awaitingHost.current = aside
    if (!path || !pickPane(hostStreamId)) navigate(hostHref)
    return true
  })
}

const StreamPickContext = createContext<((streamId: string) => boolean) | null>(null)

export function StreamPickProvider({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const pick = useStreamPicker(workspaceId)
  return <StreamPickContext.Provider value={pick}>{children}</StreamPickContext.Provider>
}

export function useStreamPick(): (streamId: string) => boolean {
  return useContext(StreamPickContext) ?? noPick
}

const noPick = () => false

export function useStreamRowPick(): (event: MouseEvent<HTMLAnchorElement>, streamId: string) => void {
  const pick = useStreamPick()
  return (event, streamId) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    if (pick(streamId)) event.preventDefault()
  }
}
