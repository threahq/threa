import {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react"
import { useLatest } from "@/hooks/use-latest"
import {
  matchPath,
  UNSAFE_DataRouterContext,
  useSearchParams,
  useLocation,
  useMatch,
  useNavigate,
  useNavigationType,
  type Location,
  type NavigateFunction,
} from "react-router-dom"
import { useCoverHistory, type CoverLanding } from "@/hooks/use-cover-close"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { PANEL_COVER } from "@/lib/covers"
import { isPagePane, isServerStreamId } from "@/lib/stream-ids"
import { BOARD_DRAFT_SCOPE_PREFIX } from "@/lib/board/draft-keys"
import { isPinnedPagePane, pagePaneAt, pagePathOf } from "@/lib/page-panes"
import { flashPane } from "@/lib/pane-flash"
import {
  PANEL_PARAM,
  activatePanelTab,
  canonicalPanelLayout,
  closePanelTab,
  focusPanelTab,
  followCurrentPanel,
  firstColumnHolds,
  followPanel,
  formatPanelLayout,
  readablePanelParam,
  fullPanelLayout,
  isPanelOnShow,
  linkedPanelOf,
  newestPanelOf,
  openPanelTab,
  openPanelTabBeside,
  openPanelTabWith,
  panelIdsOf,
  parsePanelLayout,
  primaryPanelOf,
  replacePanelTab,
  splitPanelTab,
  dropPanelTab,
  routePaneAfter,
  isRoutePane,
  type PaneDrop,
  type PanelLayout,
  type PanelSection,
  type SplitDirection,
} from "@/lib/panel-tabs"

export function isDraftPanel(panelId: string): boolean {
  return panelId.startsWith("draft:")
}

export function parseDraftPanel(panelId: string): { parentStreamId: string; anchorId: string } | null {
  if (!isDraftPanel(panelId)) return null
  const parts = panelId.split(":")
  if (parts.length !== 3) return null
  const [, parentStreamId, anchorId] = parts
  if (!parentStreamId || !anchorId) return null
  return { parentStreamId, anchorId }
}

export function createDraftPanelId(parentStreamId: string, anchorId: string): string {
  return `draft:${parentStreamId}:${anchorId}`
}

const CONVERSATION_PANEL_PREFIX = "conv:"

export function isConversationPanel(panelId: string): boolean {
  return panelId.startsWith(CONVERSATION_PANEL_PREFIX)
}

export function parseConversationPanel(panelId: string): string | null {
  if (!isConversationPanel(panelId)) return null
  const conversationId = panelId.slice(CONVERSATION_PANEL_PREFIX.length)
  return conversationId || null
}

export function createConversationPanelId(conversationId: string): string {
  return `${CONVERSATION_PANEL_PREFIX}${conversationId}`
}

const CONVERSATIONS_PANEL_PREFIX = "convs:"

export function parseConversationsPanel(panelId: string): string | null {
  if (!panelId.startsWith(CONVERSATIONS_PANEL_PREFIX)) return null
  return panelId.slice(CONVERSATIONS_PANEL_PREFIX.length) || null
}

export function createConversationsPanelId(streamId: string): string {
  return `${CONVERSATIONS_PANEL_PREFIX}${streamId}`
}

const COMPOSE_PANEL_PREFIX = "compose:"

function isComposePanel(panelId: string): boolean {
  return panelId.startsWith(COMPOSE_PANEL_PREFIX)
}

const PANEL_ID_RESERVED = /[%.*-]/g

export function parseComposeDraft(panelId: string): string | null {
  if (!isComposePanel(panelId)) return null
  try {
    return decodeURIComponent(panelId.slice(COMPOSE_PANEL_PREFIX.length)) || null
  } catch {
    return null
  }
}

export function parseComposePanel(panelId: string): string | null {
  const draftKey = parseComposeDraft(panelId)
  return draftKey && !draftKey.startsWith(BOARD_DRAFT_SCOPE_PREFIX) ? draftKey : null
}

export function createComposePanelId(draftKey: string): string {
  const escaped = draftKey.replace(PANEL_ID_RESERVED, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${COMPOSE_PANEL_PREFIX}${escaped}`
}

const ASIDE_PANEL_PREFIX = "aside:"

export function parseAsidePanel(panelId: string): string | null {
  if (!panelId.startsWith(ASIDE_PANEL_PREFIX)) return null
  return panelId.slice(ASIDE_PANEL_PREFIX.length) || null
}

export function createAsidePanelId(hostStreamId: string): string {
  return `${ASIDE_PANEL_PREFIX}${hostStreamId}`
}

const CONTEXT_PANEL_PREFIX = "context:"

export function parseContextPanel(panelId: string): { streamId: string; filter: string | null } | null {
  if (!panelId.startsWith(CONTEXT_PANEL_PREFIX)) return null
  const [streamId, filter] = panelId.slice(CONTEXT_PANEL_PREFIX.length).split(":")
  if (!streamId) return null
  return { streamId, filter: filter || null }
}

export function createContextPanelId(streamId: string, filter: string | null = null): string {
  return filter ? `${CONTEXT_PANEL_PREFIX}${streamId}:${filter}` : `${CONTEXT_PANEL_PREFIX}${streamId}`
}

export function contextPanelOf(layout: PanelLayout, streamId: string): string | null {
  return panelIdsOf(layout).find((id) => parseContextPanel(id)?.streamId === streamId) ?? null
}

const PERSONA_TEST_PANEL_PREFIX = "test:"

export function parsePersonaTestPanel(panelId: string): string | null {
  if (!panelId.startsWith(PERSONA_TEST_PANEL_PREFIX)) return null
  return panelId.slice(PERSONA_TEST_PANEL_PREFIX.length) || null
}

export function createPersonaTestPanelId(personaId: string): string {
  return `${PERSONA_TEST_PANEL_PREFIX}${personaId}`
}

export function paneIdentity(panelId: string): string {
  const context = parseContextPanel(panelId)
  return context ? createContextPanelId(context.streamId) : panelId
}

export function presentsAsDrawer(panelId: string): boolean {
  return parseContextPanel(panelId) !== null
}

export function coverPaneOf(layout: PanelLayout, panelId: string): string {
  const streamId = streamOwning(panelId)
  if (!streamId) return panelId
  return panelIdsOf(layout).includes(streamId) ? streamId : panelId
}

function streamOwning(panelId: string): string | null {
  return (
    parseComposePanel(panelId) ??
    parseAsidePanel(panelId) ??
    parseContextPanel(panelId)?.streamId ??
    parseConversationsPanel(panelId)
  )
}

function panesOwnedBy(layout: PanelLayout, streamId: string): string[] {
  return panelIdsOf(layout).filter((id) => streamOwning(id) === streamId)
}

function showOverRoute(layout: PanelLayout, route: string, panelId: string): PanelLayout {
  const cleared = panelIdsOf(layout)
    .filter((id) => id !== route && id !== panelId)
    .reduce(closePanelTab, layout)
  return panelIdsOf(cleared).includes(panelId) ? cleared : openPanelTabBeside(cleared, route, panelId)
}

export interface OpenPanelOptions {
  replace?: boolean
  beside?: string
}

interface PanelContextValue {
  panelId: string | null
  layout: PanelLayout
  section: PanelSection | null
  tabbed: boolean
  shownPanes: number
  hasTabs: boolean
  inFirstColumn: boolean
  onRoute: boolean
  phone: boolean
  canClosePanel: boolean

  getPanelUrl: (panelId: string) => string
  getFocusedPanelUrl: (panelId: string) => string
  openPanel: (panelId: string, options?: OpenPanelOptions) => void
  openAtMessage: (streamId: string, messageId: string, closeOwn: boolean) => void
  getNavigateUrl: (panelId: string) => string
  getTabUrl: (panelId: string) => string
  closePanel: () => void
  closeTab: (panelId: string) => void
  closeTabs: (panelIds: readonly string[]) => void
  canCloseTab: (panelId: string) => boolean
  reopenTab: () => string | null
  canReopenTab: () => boolean
  splitTab: (panelId: string, direction: SplitDirection) => void
  focusTab: (panelId: string | null) => void
  dropTab: (panelId: string, drop: PaneDrop) => string | null
  dropLink: (href: string, drop: PaneDrop) => string | null
  linkPane: (href: string) => string | null
  splits: readonly SplitDirection[]
  setCurrentPane: (panelId: string) => void
  markCurrentPane: (panelId: string) => void
  showPanes: (edit: (layout: PanelLayout) => PanelLayout, panelId: string) => void
  ownsCover: boolean
  pageSearch: string
  navigateIn: (to: PaneLink, replace: boolean) => boolean
}

export interface PaneLink {
  pathname: string
  search: string
  hash?: string
}

interface PanelOps {
  layout: PanelLayout
  urlFor: (edit: (layout: PanelLayout) => PanelLayout, dropDeepLink?: boolean, focus?: string | null) => string
  open: (
    edit: (layout: PanelLayout) => PanelLayout,
    replace: boolean,
    focus?: string | null,
    deepLink?: string | null,
    focusQuery?: string,
    hash?: string
  ) => void
  pageQuery: (panelId: string) => string
  navigatePane: (own: string, to: PaneLink, replace: boolean) => boolean
  tabbed: boolean
  phone: boolean
  routePane: string | null
  contextual: (layout: PanelLayout, panelId: string, scopeId: string | null) => PanelLayout
  closeTab: (panelId: string) => void
  closeTabs: (panelIds: readonly string[]) => void
  canCloseTab: (panelId: string) => boolean
  reopenTab: (scopeId: string | null) => string | null
  canReopenTab: () => boolean
  splitTab: (panelId: string, direction: SplitDirection) => void
  focusTab: (panelId: string | null) => void
  dropTab: (panelId: string, drop: PaneDrop) => string | null
  dropLink: (href: string, drop: PaneDrop) => string | null
  linkPane: (href: string) => string | null
  setCurrentPane: (panelId: string) => void
  markCurrentPane: (panelId: string) => void
  coverOwner: string | null
  tabFocusHandoff: MutableRefObject<string | null>
  paneShortcutQueue: MutableRefObject<PaneShortcutQueue>
  paneFocusLanding: MutableRefObject<number>
}

export interface PaneShortcutQueue {
  navigatedFrom: string | null
  waitingSince: number
  pending: string[]
}

const PanelOpsContext = createContext<PanelOps | null>(null)
const PanelContext = createContext<PanelContextValue | null>(null)
const PanelIdContext = createContext<string | null | undefined>(undefined)
const LatestPanelContext = createContext<(() => PanelContextValue) | null>(null)
const LatestRouteContext = createContext<(() => { location: Location; navigate: NavigateFunction }) | null>(null)
const CurrentPaneContext = createContext<string | null>(null)

const DEEP_LINK_PARAM = "m"

function dropDeepLink(params: URLSearchParams) {
  params.delete(DEEP_LINK_PARAM)
}

function setLayoutParam(params: URLSearchParams, layout: PanelLayout, path: string | null) {
  const value = formatPanelLayout(canonicalPanelLayout(layout, path))
  if (value) params.set(PANEL_PARAM, value)
  else params.delete(PANEL_PARAM)
}

function withLayout(
  params: URLSearchParams,
  layout: PanelLayout,
  path: string | null,
  coverOwner: string | null
): URLSearchParams {
  const next = new URLSearchParams(params)
  if (coverOwner !== null && !isPanelOnShow(layout, coverOwner)) dropDeepLink(next)
  setLayoutParam(next, layout, path)
  return next
}

function hrefOf(pathname: string, params: URLSearchParams): string {
  const query = params.toString()
  return query ? `${pathname}?${readablePanelParam(query)}` : pathname
}

const NO_SPLITS: readonly SplitDirection[] = []

const STREAM_ROUTE = "/w/:workspaceId/s/:streamId"

const PERSONA_ROUTE = "/w/:workspaceId/settings/personas/:personaId"

export const PERSONA_PANE = "page:persona"

function withoutForeignPersonaTests(layout: PanelLayout, keep: string | null): PanelLayout {
  return panelIdsOf(layout)
    .filter((id) => id !== keep && parsePersonaTestPanel(id) !== null)
    .reduce(closePanelTab, layout)
}

function closing(layout: PanelLayout, panelId: string): PanelLayout {
  if (isPinnedPagePane(panelId)) return layout
  return panesOwnedBy(layout, panelId).reduce(closePanelTab, closePanelTab(layout, panelId))
}

const MAX_CLOSED_TABS = 20

const PANE_SWITCH_STATE = { paneSwitch: true }

export function isPaneSwitch(state: unknown): boolean {
  return (state as typeof PANE_SWITCH_STATE | null)?.paneSwitch === true
}

function sectionCount(layout: PanelLayout): number {
  return layout.columns.reduce((count, column) => count + column.length, 0)
}

function buildValue(
  ops: PanelOps,
  scopeId: string | null,
  scopeSection: PanelSection | null,
  splits: readonly SplitDirection[] = NO_SPLITS,
  shownPanes: number = sectionCount(ops.layout)
): PanelContextValue {
  const { layout } = ops
  const own = scopeId ?? primaryPanelOf(layout)
  const focusOnOpen = (panelId: string) => (ops.phone || panelIdsOf(layout).includes(panelId) ? panelId : null)
  const supersede = (current: PanelLayout, panelId: string) => {
    if (!own) return openPanelTab(current, panelId)
    const overview = panelId === own ? null : contextPanelOf(current, own)
    const next = replacePanelTab(current, own, panelId)
    return overview ? closePanelTab(next, overview) : next
  }
  return {
    panelId: own,
    layout,
    section: scopeSection ?? layout.columns[0]?.[0] ?? null,
    tabbed: ops.tabbed && !ops.phone && (scopeSection?.ids.length ?? 0) > 1,
    shownPanes,
    hasTabs: ops.tabbed,
    inFirstColumn: ops.tabbed && own !== null && firstColumnHolds(layout, own),
    onRoute: own !== null && own === ops.routePane,
    phone: ops.phone,
    canClosePanel: own !== null && ops.canCloseTab(own),
    getPanelUrl: (panelId) =>
      ops.urlFor((current) => ops.contextual(current, panelId, scopeId), false, focusOnOpen(panelId)),
    getFocusedPanelUrl: (panelId) =>
      ops.urlFor((current) => focusPanelTab(ops.contextual(current, panelId, scopeId), panelId)),
    openPanel: (panelId, options) =>
      options?.replace
        ? ops.open((current) => supersede(current, panelId), true)
        : ops.open(
            (current) =>
              ops.contextual(
                current,
                panelId,
                options?.beside !== undefined && panelIdsOf(current).includes(options.beside) ? options.beside : scopeId
              ),
            false,
            focusOnOpen(panelId)
          ),
    openAtMessage: (streamId, messageId, closeOwn) =>
      ops.open(
        (current) => {
          const opened = ops.contextual(current, streamId, scopeId)
          return closeOwn && own ? closePanelTab(opened, own) : opened
        },
        false,
        streamId,
        messageId
      ),
    getNavigateUrl: (panelId) => ops.urlFor((current) => supersede(current, panelId)),
    getTabUrl: (panelId) =>
      ops.urlFor(
        (current) => activatePanelTab(current, panelId),
        scopeId !== null && scopeId === ops.coverOwner && panelId !== scopeId,
        panelId
      ),
    closePanel: () => {
      if (own) ops.closeTab(own)
    },
    closeTab: ops.closeTab,
    closeTabs: ops.closeTabs,
    canCloseTab: ops.canCloseTab,
    reopenTab: () => ops.reopenTab(scopeId),
    canReopenTab: ops.canReopenTab,
    splitTab: ops.splitTab,
    focusTab: ops.focusTab,
    dropTab: ops.dropTab,
    dropLink: ops.dropLink,
    linkPane: ops.linkPane,
    splits,
    setCurrentPane: ops.setCurrentPane,
    markCurrentPane: ops.markCurrentPane,
    showPanes: (edit, panelId) => ops.open(edit, false, panelId),
    ownsCover: own !== null && own === ops.coverOwner,
    pageSearch: own === null ? "" : ops.pageQuery(own),
    navigateIn: (to, replace) => own !== null && ops.navigatePane(own, to, replace),
  }
}

function phonePaneOf(layout: PanelLayout): string | null {
  return layout.focused?.at(-1) ?? newestPanelOf(layout)
}

function routePaneAt(pathname: string): string | null {
  const streamId = matchPath(STREAM_ROUTE, pathname)?.params.streamId
  if (streamId) return streamId
  return pagePaneAt(pathname) ?? (matchPath(PERSONA_ROUTE, pathname) ? PERSONA_PANE : null)
}

function routePathOf(workspaceId: string | undefined, panelId: string): string {
  const page = pagePathOf(panelId)
  return page === null ? `/w/${workspaceId}/s/${panelId}` : `/w/${workspaceId}${page}`
}

const PANE_PARAMS = [PANEL_PARAM, DEEP_LINK_PARAM]

function pageQueryOf(params: URLSearchParams): string {
  const own = new URLSearchParams(params)
  for (const key of PANE_PARAMS) own.delete(key)
  return own.toString()
}

function isPermalink(params: URLSearchParams): boolean {
  return params.has(DEEP_LINK_PARAM) && pageQueryOf(params) === ""
}

function withPaneParams(query: string, params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(query)
  for (const key of PANE_PARAMS) {
    const value = params.get(key)
    if (value !== null) next.set(key, value)
  }
  return next
}

function routeParamsOf(
  from: string | null,
  params: URLSearchParams,
  to: string | null,
  pageQuery: (panelId: string) => string
): URLSearchParams {
  if (to === from || to === null || from === null) return new URLSearchParams(params)
  if (pagePathOf(from) === null && pagePathOf(to) === null) return new URLSearchParams(params)
  return withPaneParams(pagePathOf(to) === null ? "" : pageQuery(to), params)
}

interface PageQueries {
  workspaceId: string | undefined
  route: string | null
  query: string
  kept: ReadonlyMap<string, string>
}

interface PaneState {
  layout: PanelLayout
  path: string | null
  deepLink: string | null
  front: string | null
  coverOwner: string | null
}

function followPanes(
  state: PaneState,
  layout: PanelLayout,
  path: string | null,
  deepLink: string | null,
  restored: boolean,
  phone: boolean
): PaneState {
  const moved = state.layout !== layout
  const focused = layout.focused?.find((id) => !state.layout.focused?.includes(id))
  const followed = moved ? followCurrentPanel(state.layout, layout, state.front) : state.front
  const opened = panelIdsOf(layout).length > panelIdsOf(state.layout).length && !restored
  const named = path !== null && path !== state.path && !opened
  let front = focused ?? (named ? path : followed)
  if (phone && moved) front = phonePaneOf(layout)
  const set = !restored && deepLink !== null && deepLink !== state.deepLink
  let coverOwner = state.coverOwner
  if (set && front !== null) coverOwner = coverPaneOf(layout, front)
  else if (moved && coverOwner !== null) coverOwner = followPanel(state.layout, layout, coverOwner)
  return { layout, path, deepLink, front, coverOwner }
}

interface PanelProviderProps {
  children: ReactNode
}

interface Target {
  pathname: string
  path: string | null
}

export function PanelProvider({ children }: PanelProviderProps) {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const restored = useNavigationType() === "POP"
  const router = useContext(UNSAFE_DataRouterContext)?.router ?? null
  const workspaceId = useMatch("/w/:workspaceId/*")?.params.workspaceId
  const routePane = routePaneAt(location.pathname)
  const personaId = useMatch(PERSONA_ROUTE)?.params.personaId
  const personaTest = personaId ? createPersonaTestPanelId(personaId) : null
  const tabbed = routePane !== null

  const panelValue = searchParams.get(PANEL_PARAM)
  const layout = useMemo(
    () => fullPanelLayout(routePane, withoutForeignPersonaTests(parsePanelLayout(panelValue), personaTest)),
    [routePane, panelValue, personaTest]
  )

  const deepLink = searchParams.get(DEEP_LINK_PARAM)

  const phone = useIsMobileOrCoarse()
  const [paneState, setPaneState] = useState<PaneState>(() => {
    const newest = phonePaneOf(layout)
    let front = newest
    if (!phone && layout.focused === undefined && routePane !== null && !isPinnedPagePane(routePane))
      front = followPanel(layout, layout, routePane)
    return {
      layout,
      path: routePane,
      deepLink,
      front,
      coverOwner: newest === null ? null : coverPaneOf(layout, newest),
    }
  })
  let panes = paneState
  if (panes.layout !== layout || panes.deepLink !== deepLink) {
    panes = followPanes(panes, layout, routePane, deepLink, restored, phone)
    setPaneState(panes)
  }
  const { coverOwner, front } = panes
  const setFront = useCallback(
    (panelId: string) => setPaneState((state) => (state.front === panelId ? state : { ...state, front: panelId })),
    []
  )

  const routeQuery = routePane !== null && pagePathOf(routePane) !== null ? pageQueryOf(searchParams) : ""
  const [pageQueries, setPageQueries] = useState<PageQueries>({
    workspaceId,
    route: routePane,
    query: routeQuery,
    kept: new Map(),
  })
  let queries = pageQueries
  if (queries.workspaceId !== workspaceId) {
    queries = { workspaceId, route: routePane, query: routeQuery, kept: new Map() }
    setPageQueries(queries)
  } else if (queries.route !== routePane || queries.query !== routeQuery) {
    const left = queries.route
    const kept =
      left !== null && left !== routePane && pagePathOf(left) !== null
        ? new Map(queries.kept).set(left, queries.query)
        : queries.kept
    queries = { workspaceId, route: routePane, query: routeQuery, kept }
    setPageQueries(queries)
  }
  const { kept } = queries
  const pageQuery = useCallback(
    (panelId: string) => (panelId === routePane ? routeQuery : (kept.get(panelId) ?? "")),
    [routePane, routeQuery, kept]
  )
  const keepPageQuery = useCallback(
    (panelId: string, query: string) =>
      setPageQueries((state) => ({ ...state, kept: new Map(state.kept).set(panelId, query) })),
    []
  )
  const routeParams = useCallback(
    (to: string | null, query?: string) =>
      query !== undefined && to !== null
        ? withPaneParams(query, searchParams)
        : routeParamsOf(routePane, searchParams, to, pageQuery),
    [routePane, searchParams, pageQuery]
  )

  const targetOf = useCallback(
    (next: PanelLayout, focus: string | null = null): Target | null => {
      if (routePane === null || isPinnedPagePane(routePane)) return { pathname: location.pathname, path: routePane }
      const current = focus ?? followCurrentPanel(layout, next, front)
      const after = routePaneAfter(layout, next, routePane, focus ?? front)
      const follows =
        !phone &&
        !isPagePane(routePane) &&
        current !== null &&
        isServerStreamId(current) &&
        panelIdsOf(next).includes(current)
      const path = follows ? current : after
      if (path === null) return null
      return { pathname: path === routePane ? location.pathname : routePathOf(workspaceId, path), path }
    },
    [routePane, layout, front, location.pathname, workspaceId, phone]
  )

  const landingsOf = useCallback(
    (next: PanelLayout, to: Target, params: URLSearchParams): [CoverLanding, ...CoverLanding[]] => {
      const landing = (pathname: string, path: string | null) => {
        const landed = routeParamsOf(routePane, params, path, pageQuery)
        setLayoutParam(landed, next, path)
        return { pathname, params: landed }
      }
      const movable = routePane !== null && !isPinnedPagePane(routePane)
      const others = movable ? panelIdsOf(next).filter((id) => id !== to.path && isRoutePane(id)) : []
      return [landing(to.pathname, to.path), ...others.map((id) => landing(routePathOf(workspaceId, id), id))]
    },
    [routePane, pageQuery, workspaceId]
  )

  const setCurrentPane = useCallback(
    (panelId: string) => {
      setFront(panelId)
      if (phone) return
      const live = router?.state.location ?? location
      const livePane = routePaneAt(live.pathname)
      const liveParams = new URLSearchParams(live.search)
      const liveLayout = fullPanelLayout(livePane, parsePanelLayout(liveParams.get(PANEL_PARAM)))
      if (livePane === null || !panelIdsOf(liveLayout).includes(panelId)) return
      if (panelId === livePane || !isServerStreamId(panelId) || isPagePane(livePane)) return
      const base = routeParamsOf(livePane, liveParams, panelId, pageQuery)
      const params = withLayout(base, liveLayout, panelId, coverOwner)
      navigate(hrefOf(routePathOf(workspaceId, panelId), params), {
        replace: true,
        flushSync: true,
        state: PANE_SWITCH_STATE,
      })
    },
    [setFront, router, location, coverOwner, navigate, workspaceId, phone, pageQuery]
  )

  const contextual = useCallback(
    (current: PanelLayout, panelId: string, scopeId: string | null) => {
      const from = scopeId ?? (phone ? front : null)
      const overRoute =
        phone && routePane !== null && parseAsidePanel(from ?? routePane) === null && streamOwning(panelId) === null
      return overRoute
        ? showOverRoute(current, routePane, panelId)
        : openPanelTabBeside(current, from ?? routePane, panelId)
    },
    [routePane, phone, front]
  )

  const urlFor = useCallback(
    (edit: (layout: PanelLayout) => PanelLayout, dropsDeepLink = false, focus: string | null = null) => {
      const next = edit(layout)
      const to = targetOf(next, focus)
      if (to === null) return `${location.pathname}${location.search}`
      const params = withLayout(routeParams(to.path), next, to.path, coverOwner)
      if (dropsDeepLink) dropDeepLink(params)
      return hrefOf(to.pathname, params)
    },
    [routeParams, location.pathname, location.search, layout, coverOwner, targetOf]
  )

  const open = useCallback(
    (
      edit: (layout: PanelLayout) => PanelLayout,
      replace: boolean,
      focus: string | null = null,
      deepLink: string | null = null,
      focusQuery?: string,
      hash = ""
    ) => {
      const next = edit(layout)
      const to = targetOf(next, focus)
      if (to === null) return
      if (focus !== null) setFront(focus)
      const base = routeParams(to.path, to.path === focus ? focusQuery : undefined)
      const params = withLayout(base, next, to.path, coverOwner)
      if (deepLink !== null) params.set(DEEP_LINK_PARAM, deepLink)
      const path = hrefOf(to.pathname, params)
      const href = `${path}${hash}`
      if (path === hrefOf(location.pathname, searchParams) && (!hash || hash === location.hash)) {
        if (deepLink !== null) navigate(href, { replace: true })
        else if (focus !== null) flashPane(focus)
        return
      }
      navigate(href, { replace })
    },
    [layout, targetOf, setFront, routeParams, searchParams, coverOwner, navigate, location.pathname, location.hash]
  )

  const linkedPane = useCallback(
    (to: PaneLink) => {
      const params = new URLSearchParams(to.search)
      if (params.has(PANEL_PARAM) || matchPath("/w/:workspaceId/*", to.pathname)?.params.workspaceId !== workspaceId)
        return null
      const target = routePaneAt(to.pathname)
      return target !== null && isRoutePane(target) ? { target, params } : null
    },
    [workspaceId]
  )

  const openLinked = useCallback(
    (
      edit: (layout: PanelLayout) => PanelLayout,
      replace: boolean,
      target: string,
      params: URLSearchParams,
      hash?: string
    ) => {
      const page = pagePathOf(target) !== null
      if (page) keepPageQuery(target, params.toString())
      open(edit, replace, target, page ? null : params.get(DEEP_LINK_PARAM), params.toString(), hash)
    },
    [keepPageQuery, open]
  )

  const navigatePane = useCallback(
    (own: string, to: PaneLink, replace: boolean): boolean => {
      const link = linkedPane(to)
      if (link === null) return false
      const { target, params } = link
      if (phone && target !== own) return false
      const { hash = "" } = to
      const page = pagePathOf(own) !== null
      if (
        !page &&
        target === own &&
        params.toString() === "" &&
        !hash &&
        [...searchParams.keys()].every((key) => key === PANEL_PARAM)
      ) {
        flashPane(own)
        return true
      }
      if (!page && !replace && target !== own && pagePathOf(target) === null) {
        const shown = panelIdsOf(layout).includes(target)
        if (!shown && parseAsidePanel(own) !== target) return false
        if (
          shown &&
          !params.has(DEEP_LINK_PARAM) &&
          formatPanelLayout(activatePanelTab(layout, target)) === formatPanelLayout(layout)
        ) {
          setCurrentPane(target)
          flashPane(target)
          return true
        }
        openLinked(
          (current) => (shown ? activatePanelTab(current, target) : openPanelTabBeside(current, own, target)),
          false,
          target,
          params,
          hash
        )
        return true
      }
      if (!page && (replace || target !== own || (!isPermalink(params) && !hash))) return false
      if (page && target === own && own !== routePane) {
        keepPageQuery(own, params.toString())
        return true
      }
      if (page && target === own) {
        navigate(`${hrefOf(location.pathname, withPaneParams(to.search, searchParams))}${hash}`, { replace })
        return true
      }
      openLinked((current) => replacePanelTab(current, own, target), replace, target, params, hash)
      return true
    },
    [
      linkedPane,
      routePane,
      keepPageQuery,
      searchParams,
      navigate,
      location.pathname,
      openLinked,
      phone,
      layout,
      setCurrentPane,
    ]
  )

  const closedTabs = useRef<string[]>([])
  const { closeTo } = useCoverHistory(PANEL_COVER)
  const canCloseTab = useCallback(
    (panelId: string) => {
      const next = closing(layout, panelId)
      return next !== layout && targetOf(next) !== null
    },
    [layout, targetOf]
  )
  const closeTabs = useCallback(
    (panelIds: readonly string[]) => {
      const ordered = [...panelIds.filter((id) => id !== routePane), ...panelIds.filter((id) => id === routePane)]
      let next = layout
      const closed: string[] = []
      for (const panelId of ordered) {
        const after = closing(next, panelId)
        if (after === next || targetOf(after) === null) continue
        next = after
        closed.push(panelId)
      }
      if (closed.length === 0) return
      const to = targetOf(next)!
      const remembered = closed.filter((id) => !isDraftPanel(id) && !isComposePanel(id) && parseAsidePanel(id) === null)
      closedTabs.current = [...closedTabs.current.filter((id) => !remembered.includes(id)), ...remembered].slice(
        -MAX_CLOSED_TABS
      )
      const params = new URLSearchParams(searchParams)
      if (coverOwner !== null && closed.includes(coverOwner)) dropDeepLink(params)
      closeTo(landingsOf(next, to, params))
    },
    [closeTo, routePane, targetOf, landingsOf, searchParams, layout, coverOwner]
  )
  const closeTab = useCallback((panelId: string) => closeTabs([panelId]), [closeTabs])

  const findReopenable = useCallback(() => {
    const shown = new Set(panelIdsOf(layout).map(paneIdentity))
    return [...closedTabs.current]
      .reverse()
      .find((id) => !shown.has(paneIdentity(id)) && (parsePersonaTestPanel(id) === null || id === personaTest))
  }, [layout, personaTest])
  const canReopenTab = useCallback(() => findReopenable() !== undefined, [findReopenable])

  const reopenTab = useCallback(
    (scopeId: string | null) => {
      const panelId = findReopenable()
      if (!panelId) return null
      closedTabs.current = closedTabs.current.filter((id) => id !== panelId)
      const from = scopeId ?? routePane
      const beside = from !== null && firstColumnHolds(layout, from)
      open(
        (current) => (beside ? openPanelTabBeside(current, from, panelId) : openPanelTabWith(current, from, panelId)),
        false,
        panelId
      )
      return panelId
    },
    [findReopenable, open, routePane, layout]
  )

  const splitTab = useCallback(
    (panelId: string, direction: SplitDirection) =>
      open((current) => splitPanelTab(current, panelId, direction), true, panelId),
    [open]
  )

  const dropTab = useCallback(
    (panelId: string, drop: PaneDrop) => {
      if (dropPanelTab(layout, panelId, drop) === layout) return null
      open((current) => dropPanelTab(current, panelId, drop), panelIdsOf(layout).includes(panelId), panelId)
      return panelId
    },
    [open, layout]
  )

  const droppedPane = useCallback(
    (href: string) => {
      let url: URL
      try {
        url = new URL(href)
      } catch {
        return null
      }
      if (url.origin !== window.location.origin) return null
      const params = new URLSearchParams(url.search)
      if (!params.has(PANEL_PARAM)) return linkedPane(url)
      if (matchPath("/w/:workspaceId/*", url.pathname)?.params.workspaceId !== workspaceId) return null
      const path = routePaneAt(url.pathname)
      const next = fullPanelLayout(path, parsePanelLayout(params.get(PANEL_PARAM)))
      const target = linkedPanelOf(layout, routePane, next, path)
      params.delete(PANEL_PARAM)
      return target === null ? null : { target, params }
    },
    [linkedPane, workspaceId, layout, routePane]
  )

  const linkPane = useCallback((href: string) => droppedPane(href)?.target ?? null, [droppedPane])

  const dropLink = useCallback(
    (href: string, drop: PaneDrop) => {
      const link = droppedPane(href)
      if (link === null || dropPanelTab(layout, link.target, drop) === layout) return null
      openLinked(
        (current) => dropPanelTab(current, link.target, drop),
        panelIdsOf(layout).includes(link.target),
        link.target,
        link.params
      )
      return link.target
    },
    [droppedPane, openLinked, layout]
  )

  const focusTab = useCallback(
    (panelId: string | null) => {
      if (panelId !== null) {
        if (isPinnedPagePane(panelId)) return
        if (parsePanelLayout(new URLSearchParams(window.location.search).get(PANEL_PARAM)).focused?.includes(panelId))
          return
        open((current) => focusPanelTab(current, panelId), false)
        return
      }
      const next = focusPanelTab(layout, null)
      if (next === layout) return
      const to = targetOf(next)
      if (to === null) return
      closeTo(landingsOf(next, to, searchParams))
    },
    [open, closeTo, layout, searchParams, targetOf, landingsOf]
  )

  const tabFocusHandoff = useRef<string | null>(null)
  const paneShortcutQueue = useRef<PaneShortcutQueue>({ navigatedFrom: null, waitingSince: 0, pending: [] })
  const paneFocusLanding = useRef(0)

  const ops = useMemo<PanelOps>(
    () => ({
      layout,
      urlFor,
      open,
      tabbed,
      phone,
      routePane,
      contextual,
      closeTab,
      closeTabs,
      canCloseTab,
      reopenTab,
      canReopenTab,
      splitTab,
      focusTab,
      dropTab,
      dropLink,
      linkPane,
      setCurrentPane,
      markCurrentPane: setFront,
      coverOwner,
      pageQuery,
      navigatePane,
      tabFocusHandoff,
      paneShortcutQueue,
      paneFocusLanding,
    }),
    [
      layout,
      urlFor,
      open,
      tabbed,
      phone,
      contextual,
      closeTab,
      closeTabs,
      canCloseTab,
      reopenTab,
      canReopenTab,
      splitTab,
      focusTab,
      dropTab,
      dropLink,
      linkPane,
      setCurrentPane,
      setFront,
      coverOwner,
      pageQuery,
      navigatePane,
    ]
  )
  const value = useMemo(() => buildValue(ops, null, null), [ops])
  const latestPanel = useLatest(value)
  const latestRoute = useLatest({ location, navigate })

  return (
    <PanelOpsContext.Provider value={ops}>
      <PanelContext.Provider value={value}>
        <PanelIdContext.Provider value={value.panelId}>
          <LatestPanelContext.Provider value={latestPanel}>
            <LatestRouteContext.Provider value={latestRoute}>
              <CurrentPaneContext.Provider value={front}>{children}</CurrentPaneContext.Provider>
            </LatestRouteContext.Provider>
          </LatestPanelContext.Provider>
        </PanelIdContext.Provider>
      </PanelContext.Provider>
    </PanelOpsContext.Provider>
  )
}

export function PaneScope({
  panelId,
  section,
  splits,
  children,
}: {
  panelId: string
  section: PanelSection
  splits: readonly SplitDirection[]
  children: ReactNode
}) {
  const ops = useContext(PanelOpsContext)
  if (!ops) throw new Error("PaneScope must be used within a PanelProvider")
  const displayed = useContext(DisplayedPanelLayoutContext)
  const shownPanes = sectionCount(displayed ?? ops.layout)
  const ids = section.ids.join(".")
  const { active } = section
  const directions = splits.join(".")
  const value = useMemo(
    () =>
      buildValue(
        ops,
        panelId,
        { ids: ids.split("."), active },
        directions ? (directions.split(".") as SplitDirection[]) : NO_SPLITS,
        shownPanes
      ),
    [ops, panelId, ids, active, directions, shownPanes]
  )
  const latestPanel = useLatest(value)
  return (
    <PanelContext.Provider value={value}>
      <PanelIdContext.Provider value={panelId}>
        <LatestPanelContext.Provider value={latestPanel}>{children}</LatestPanelContext.Provider>
      </PanelIdContext.Provider>
    </PanelContext.Provider>
  )
}

export function usePanelTabFocusHandoff(): MutableRefObject<string | null> {
  const ops = useContext(PanelOpsContext)
  if (!ops) throw new Error("usePanelTabFocusHandoff must be used within a PanelProvider")
  return ops.tabFocusHandoff
}

export function usePaneShortcutQueue(): MutableRefObject<PaneShortcutQueue> {
  const ops = useContext(PanelOpsContext)
  if (!ops) throw new Error("usePaneShortcutQueue must be used within a PanelProvider")
  return ops.paneShortcutQueue
}

export function usePaneFocusLanding(): MutableRefObject<number> {
  const ops = useContext(PanelOpsContext)
  if (!ops) throw new Error("usePaneFocusLanding must be used within a PanelProvider")
  return ops.paneFocusLanding
}

export function useCurrentPane(): string | null {
  return useContext(CurrentPaneContext)
}

const InPaneDrawerContext = createContext(false)
export const InPaneDrawerProvider = InPaneDrawerContext.Provider
export function useInPaneDrawer(): boolean {
  return useContext(InPaneDrawerContext)
}

const DisplayedPanelLayoutContext = createContext<PanelLayout | null>(null)

export const DisplayedPanelLayoutProvider = DisplayedPanelLayoutContext.Provider

export function useDisplayedPanelLayout(): PanelLayout {
  const { layout } = usePanel()
  return useContext(DisplayedPanelLayoutContext) ?? layout
}

export function usePanel(): PanelContextValue {
  const context = useContext(PanelContext)
  if (!context) {
    throw new Error("usePanel must be used within a PanelProvider")
  }
  return context
}

export function useOptionalPanel(): PanelContextValue | null {
  return useContext(PanelContext)
}

export function usePanelId(): string | null {
  const panelId = useContext(PanelIdContext)
  if (panelId === undefined) throw new Error("usePanelId must be used within a PanelProvider")
  return panelId
}

export function useLatestPanel(): () => PanelContextValue {
  const latest = useContext(LatestPanelContext)
  if (!latest) throw new Error("useLatestPanel must be used within a PanelProvider")
  return latest
}

export function useLatestRoute(): () => { location: Location; navigate: NavigateFunction } {
  const latest = useContext(LatestRouteContext)
  if (!latest) throw new Error("useLatestRoute must be used within a PanelProvider")
  return latest
}
