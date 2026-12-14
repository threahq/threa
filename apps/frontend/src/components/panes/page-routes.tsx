import { lazy, Suspense, useMemo, useState, type ComponentType } from "react"
import { Route, Routes, UNSAFE_RouteContext } from "react-router-dom"
import { usePanel, useRevealReady } from "@/contexts"
import { pagePatternOf, type PagePanePattern } from "@/lib/page-panes"
import { PaneNavigation } from "./pane-navigation"

interface PageRoute {
  load: () => Promise<unknown>
  page: ComponentType
  reportsReady?: true
}

function route(load: () => Promise<ComponentType>, reportsReady?: true): PageRoute {
  let loaded: ComponentType | null = null
  const fetchPage = () =>
    loaded ? Promise.resolve({ default: loaded }) : load().then((page) => ({ default: (loaded = page) }))
  const Lazy = lazy(fetchPage)
  const Page = () => {
    const [Preloaded] = useState(() => loaded)
    return Preloaded ? <Preloaded /> : <Lazy />
  }
  return { load: fetchPage, page: Page, reportsReady }
}

const PAGES: Record<PagePanePattern, PageRoute> = {
  "/drafts": route(() => import("@/pages/drafts").then((m) => m.DraftsPage)),
  "/saved/:tab?": route(() => import("@/pages/saved").then((m) => m.SavedPage)),
  "/streams/:tab?": route(() => import("@/pages/streams").then((m) => m.StreamsPage)),
  "/scheduled/:tab?": route(() => import("@/pages/scheduled").then((m) => m.ScheduledPage)),
  "/board": route(() => import("@/pages/board").then((m) => m.BoardPage), true),
  "/activity/:filter?": route(() => import("@/pages/activity").then((m) => m.ActivityPage)),
  "/search": route(() => import("@/pages/search").then((m) => m.SearchPage)),
  "/memory": route(() => import("@/pages/memory").then((m) => m.MemoryPage)),
  "/labels": route(() => import("@/pages/labels").then((m) => m.LabelsPage)),
  "/labels/:labelId": route(() => import("@/pages/label-detail").then((m) => m.LabelDetailPage)),
  "/files": route(() => import("@/pages/files").then((m) => m.FilesPage)),
  "/docs": route(() => import("@/pages/docs").then((m) => m.DocsPage)),
  "/agenda": route(() => import("@/pages/outcomes").then((m) => m.OutcomesPage)),
  "/new": route(() => import("@/pages/new-message").then((m) => m.NewMessagePage)),
}

export function preloadPage(panelId: string) {
  const pattern = pagePatternOf(panelId)
  if (pattern) void PAGES[pattern].load().catch(() => undefined)
}

const NO_ROUTE = { outlet: null, matches: [], isDataRoute: false }

function Ready() {
  useRevealReady(true)
  return null
}

export function PageRoutes({
  workspaceId,
  path,
  pattern,
}: {
  workspaceId: string
  path: string
  pattern: PagePanePattern
}) {
  const { pageSearch } = usePanel()
  const { page: Page, reportsReady } = PAGES[pattern]
  const routes = useMemo(
    () => (
      <Routes location={{ pathname: `/w/${workspaceId}${path}`, search: pageSearch ? `?${pageSearch}` : "" }}>
        <Route path={`/w/:workspaceId${pattern}`} element={<Page />} />
      </Routes>
    ),
    [workspaceId, path, pageSearch, pattern, Page]
  )
  return (
    <PaneNavigation>
      <UNSAFE_RouteContext.Provider value={NO_ROUTE}>
        <Suspense fallback={null}>
          {routes}
          {!reportsReady && <Ready />}
        </Suspense>
      </UNSAFE_RouteContext.Provider>
    </PaneNavigation>
  )
}
