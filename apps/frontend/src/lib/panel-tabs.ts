import type { To, createMemoryRouter } from "react-router-dom"
import { isPinnedPagePane, pagePathOf } from "./page-panes"
import { isServerStreamId } from "./stream-ids"

export interface PanelSection {
  ids: readonly string[]
  active: string
}

type PanelColumn = readonly PanelSection[]

export interface PanelLayout {
  columns: readonly PanelColumn[]
  focused?: readonly string[]
}

export type SplitDirection = "right" | "down"

export const PANEL_PARAM = "panel"
export const TAB_SEPARATOR = "."
export const SECTION_SEPARATOR = "-"
export const ACTIVE_MARK = "*"
const FOCUS_MARK = "**"

export const NO_PANELS: PanelLayout = { columns: [] }

const RETIRED_PANEL_PREFIXES = ["convs:"]

function isRetiredPanel(id: string): boolean {
  return RETIRED_PANEL_PREFIXES.some((prefix) => id.startsWith(prefix))
}

export function parsePanelLayout(value: string | null): PanelLayout {
  if (!value) return NO_PANELS
  const seen = new Set<string>()
  const focused: string[] = []
  const columns: PanelSection[][] = []
  let stackNext = false
  for (const token of value.split(SECTION_SEPARATOR)) {
    if (token === "") {
      stackNext = columns.length > 0
      continue
    }
    const section = parseSection(token, seen, focused)
    if (!section) {
      stackNext = false
      continue
    }
    if (stackNext) columns[columns.length - 1].push(section)
    else columns.push([section])
    stackNext = false
  }
  if (columns.length === 0) return NO_PANELS
  return focused.length === 0 ? { columns } : { columns, focused }
}

function parseSection(token: string, seen: Set<string>, group: string[]): PanelSection | null {
  const ids: string[] = []
  let active: string | null = null
  let focused: string | null = null
  for (const part of token.split(TAB_SEPARATOR)) {
    const mark = [FOCUS_MARK, ACTIVE_MARK].find((candidate) => part.endsWith(candidate)) ?? ""
    const id = part.slice(0, part.length - mark.length)
    if (!id || seen.has(id) || isPinnedPagePane(id) || isRetiredPanel(id)) continue
    seen.add(id)
    ids.push(id)
    if (mark === FOCUS_MARK && focused === null) group.push((focused = id))
    else if (mark !== "" && active === null) active = id
  }
  if (ids.length === 0) return null
  return { ids, active: focused ?? active ?? ids[ids.length - 1] }
}

const PANEL_QUERY_VALUE = new RegExp(`(^|[?&])${PANEL_PARAM}=([^&#]*)`)

export function readablePanelParam(url: string): string {
  return url.replace(
    PANEL_QUERY_VALUE,
    (_, lead: string, value: string) =>
      `${lead}${PANEL_PARAM}=${value.replace(/%(3A|2A|2E|2D|2F)/gi, (escaped) => decodeURIComponent(escaped))}`
  )
}

type DataRouter = ReturnType<typeof createMemoryRouter>

export function keepPanelParamReadable(router: DataRouter): void {
  const { navigate, createHref } = router
  const readable = (to: To | null): To | null => {
    if (typeof to === "string") return readablePanelParam(to)
    return to?.search ? { ...to, search: readablePanelParam(to.search) } : to
  }
  router.navigate = ((to: To | number | null, options?: Parameters<DataRouter["navigate"]>[1]) =>
    typeof to === "number" ? navigate(to) : navigate(readable(to), options)) as DataRouter["navigate"]
  router.createHref = (location) => readablePanelParam(createHref(location))
}

export function formatPanelLayout(layout: PanelLayout): string | null {
  if (layout.columns.length === 0) return null
  return layout.columns
    .map((column) => column.map((section) => formatSection(section, layout.focused)).join(SECTION_SEPARATOR.repeat(2)))
    .join(SECTION_SEPARATOR)
}

function formatSection(section: PanelSection, focused: readonly string[] | undefined): string {
  const last = section.ids[section.ids.length - 1]
  return section.ids
    .map((id) => {
      if (id !== section.active) return id
      if (focused?.includes(id)) return `${id}${FOCUS_MARK}`
      return id === last ? id : `${id}${ACTIVE_MARK}`
    })
    .join(TAB_SEPARATOR)
}

export function panelIdsOf(layout: PanelLayout): string[] {
  return layout.columns.flatMap((column) => column.flatMap((section) => section.ids))
}

export function primaryPanelOf(layout: PanelLayout): string | null {
  return layout.columns[0]?.[0]?.active ?? null
}

export function soleFirstPanelOf(layout: PanelLayout): string | null {
  const first = layout.columns[0]
  return first?.length === 1 && first[0].ids.length === 1 ? first[0].active : null
}

export function firstColumnHolds(layout: PanelLayout, id: string): boolean {
  return !!layout.columns[0]?.some((section) => section.ids.includes(id))
}

export function newestPanelOf(layout: PanelLayout): string | null {
  return layout.columns.at(-1)?.at(-1)?.active ?? null
}

export interface PanelLocation {
  column: number
  row: number
}

export function locate(layout: PanelLayout, id: string): PanelLocation | null {
  for (const [column, sections] of layout.columns.entries()) {
    const row = sections.findIndex((section) => section.ids.includes(id))
    if (row !== -1) return { column, row }
  }
  return null
}

function sectionAt(layout: PanelLayout, at: PanelLocation): PanelSection {
  return layout.columns[at.column][at.row]
}

function withSection(layout: PanelLayout, at: PanelLocation, section: PanelSection): PanelLayout {
  return {
    columns: layout.columns.map((sections, column) =>
      column === at.column ? sections.map((current, row) => (row === at.row ? section : current)) : sections
    ),
  }
}

function insertColumn(layout: PanelLayout, index: number, section: PanelSection): PanelLayout {
  return { columns: [...layout.columns.slice(0, index), [section], ...layout.columns.slice(index)] }
}

const NOT_FLOATING: readonly string[] = []

export function floatingPanelTabs(layout: PanelLayout, stacked: boolean): readonly string[] {
  return stacked ? NOT_FLOATING : (layout.focused ?? NOT_FLOATING)
}

function withFocus(layout: PanelLayout, ids: readonly string[]): PanelLayout {
  const focused = layout.columns
    .flatMap((column) => column.map((section) => section.active))
    .filter((id) => ids.includes(id))
  return focused.length === 0 ? { columns: layout.columns } : { columns: layout.columns, focused }
}

export function focusPanelTab(layout: PanelLayout, id: string | null): PanelLayout {
  if (id === null) return layout.focused === undefined ? layout : { columns: layout.columns }
  if (layout.focused?.includes(id) || !locate(layout, id)) return layout
  return withFocus(activatePanelTab(layout, id), [id])
}

export function activatePanelTab(layout: PanelLayout, id: string): PanelLayout {
  const at = locate(layout, id)
  if (!at) return layout
  const section = sectionAt(layout, at)
  const next = section.active === id ? layout : withSection(layout, at, { ids: section.ids, active: id })
  const group = layout.focused ?? NOT_FLOATING
  if (!group.includes(section.active)) return next === layout && group.length === 0 ? layout : { columns: next.columns }
  return next === layout ? layout : withFocus(next, [...group, id])
}

function keepFocus(prev: PanelLayout, next: PanelLayout, focused = prev.focused): PanelLayout {
  return focused === undefined ? next : withFocus(next, focused)
}

function appendTab(layout: PanelLayout, at: PanelLocation, id: string): PanelLayout {
  return withSection(layout, at, { ids: [...sectionAt(layout, at).ids, id], active: id })
}

export function openPanelTab(layout: PanelLayout, id: string): PanelLayout {
  if (locate(layout, id)) return activatePanelTab(layout, id)
  if (layout.columns.length === 0) return { columns: [[{ ids: [id], active: id }]] }
  return appendTab(layout, { column: 0, row: 0 }, id)
}

export function openPanelTabBeside(layout: PanelLayout, from: string | null, id: string): PanelLayout {
  const group = layout.focused ?? NOT_FLOATING
  const inFocus = from !== null && group.includes(from)
  const placed = placeBeside(layout, from, id, inFocus)
  return inFocus ? withFocus(placed, [...group, id]) : placed
}

function placeBeside(layout: PanelLayout, from: string | null, id: string, inFocus: boolean): PanelLayout {
  if (locate(layout, id)) return activatePanelTab(layout, id)
  const at = from === null ? null : locate(layout, from)
  if (!at) return openPanelTab(layout, id)
  const right = at.column + 1
  const top = layout.columns[right]?.[0]
  if (top && !(inFocus && layout.focused?.includes(top.active))) return appendTab(layout, { column: right, row: 0 }, id)
  return insertColumn(layout, right, { ids: [id], active: id })
}

export function openPanelTabWith(layout: PanelLayout, of: string | null, id: string): PanelLayout {
  if (locate(layout, id)) return activatePanelTab(layout, id)
  const at = of ? locate(layout, of) : null
  return at ? appendTab(layout, at, id) : openPanelTab(layout, id)
}

function removeTab(layout: PanelLayout, at: PanelLocation, id: string): PanelLayout {
  const section = sectionAt(layout, at)
  const index = section.ids.indexOf(id)
  const ids = section.ids.filter((tabId) => tabId !== id)
  if (ids.length > 0) {
    const active = section.active === id ? ids[Math.min(index, ids.length - 1)] : section.active
    return withSection(layout, at, { ids, active })
  }
  const columns = layout.columns
    .map((sections, column) => (column === at.column ? sections.filter((_, row) => row !== at.row) : sections))
    .filter((sections) => sections.length > 0)
  return columns.length === 0 ? NO_PANELS : { columns }
}

export function closePanelTab(layout: PanelLayout, id: string): PanelLayout {
  const at = locate(layout, id)
  return at ? keepFocus(layout, removeTab(layout, at, id)) : layout
}

export type TabsBeside = "others" | "before" | "after" | "all"

export function tabsBeside(ids: readonly string[], id: string, which: TabsBeside): string[] {
  const index = ids.indexOf(id)
  if (which === "all") return [...ids]
  if (index === -1) return []
  if (which === "before") return ids.slice(0, index)
  if (which === "after") return ids.slice(index + 1)
  return ids.filter((other) => other !== id)
}

export function replacePanelTab(layout: PanelLayout, from: string, to: string): PanelLayout {
  if (from === to) return layout
  if (!locate(layout, from)) return openPanelTab(layout, to)
  const elsewhere = locate(layout, to)
  const rest = elsewhere ? removeTab(layout, elsewhere, to) : layout
  const at = locate(rest, from)!
  const section = sectionAt(rest, at)
  const replaced = withSection(rest, at, {
    ids: section.ids.map((id) => (id === from ? to : id)),
    active: section.active === from || layout.focused?.includes(to) ? to : section.active,
  })
  return keepFocus(
    layout,
    replaced,
    layout.focused?.map((id) => (id === from ? to : id))
  )
}

export function splitPanelTab(layout: PanelLayout, id: string, direction: SplitDirection): PanelLayout {
  const at = locate(layout, id)
  if (!at || sectionAt(layout, at).ids.length < 2) return layout
  const rest = removeTab(layout, at, id)
  const section: PanelSection = { ids: [id], active: id }
  if (direction === "right") return insertColumn(rest, at.column + 1, section)
  return {
    columns: rest.columns.map((sections, column) =>
      column === at.column ? [...sections.slice(0, at.row + 1), section, ...sections.slice(at.row + 1)] : sections
    ),
  }
}

export type PaneEdge = "left" | "right" | "top" | "bottom"

export type PaneDrop = { kind: "tab"; of: string; before: string | null } | { kind: "edge"; of: string; side: PaneEdge }

function edgeAnchor(layout: PanelLayout, id: string, of: string, target: PanelLocation): string {
  if (of !== id) return of
  return sectionAt(layout, target).ids.find((other) => other !== id) ?? id
}

export function dropPanelTab(layout: PanelLayout, id: string, drop: PaneDrop): PanelLayout {
  const from = locate(layout, id)
  const target = locate(layout, drop.of)
  const stay = from ? activatePanelTab(layout, id) : layout
  if (!target) return stay
  const anchor = drop.kind === "tab" ? (drop.before ?? drop.of) : edgeAnchor(layout, id, drop.of, target)
  if (anchor === id || !locate(layout, anchor)) return stay
  const rest = from ? removeTab(layout, from, id) : layout
  const section: PanelSection = { ids: [id], active: id }
  const at = locate(rest, anchor)!
  if (drop.kind === "tab") {
    const ids = [...sectionAt(rest, at).ids]
    ids.splice(drop.before === null ? ids.length : ids.indexOf(drop.before), 0, id)
    return keepFocus(layout, withSection(rest, at, { ids, active: id }))
  }
  if (drop.side === "left" || drop.side === "right") {
    return keepFocus(layout, insertColumn(rest, at.column + (drop.side === "right" ? 1 : 0), section))
  }
  const row = at.row + (drop.side === "bottom" ? 1 : 0)
  return keepFocus(layout, {
    columns: rest.columns.map((sections, column) =>
      column === at.column ? [...sections.slice(0, row), section, ...sections.slice(row)] : sections
    ),
  })
}

export function fitPanelLayout(
  layout: PanelLayout,
  maxColumns: number,
  stacked: boolean,
  current: string | null,
  previous: string | null = null
): PanelLayout {
  if (!stacked && layout.columns.length <= maxColumns) return layout
  const keep = stacked ? 0 : Math.max(1, maxColumns) - 1
  const folding = layout.columns.slice(keep).flat()
  if (folding.length < 2) return layout
  return { columns: [...layout.columns.slice(0, keep), [foldSections(folding, current, previous)]] }
}

export function fitPanelRows(
  layout: PanelLayout,
  maxRows: number,
  current: string | null,
  previous: string | null = null
): PanelLayout {
  const keep = Math.max(1, maxRows) - 1
  if (layout.columns.every((sections) => sections.length <= keep + 1)) return layout
  return {
    ...layout,
    columns: layout.columns.map((sections) =>
      sections.length <= keep + 1
        ? sections
        : [...sections.slice(0, keep), foldSections(sections.slice(keep), current, previous)]
    ),
  }
}

function foldSections(folding: readonly PanelSection[], current: string | null, previous: string | null): PanelSection {
  const shown =
    folding.find((section) => section.active === current) ??
    folding.find((section) => section.active === previous) ??
    folding[folding.length - 1]
  return { ids: folding.flatMap((section) => section.ids), active: shown.active }
}

export function followCurrentPanel(prev: PanelLayout, next: PanelLayout, current: string | null): string | null {
  const before = new Set(panelIdsOf(prev))
  const after = panelIdsOf(next)
  if (after.length > before.size) {
    const opened = after.filter((id) => !before.has(id))
    return opened.find((id) => isPanelOnShow(next, id)) ?? opened[opened.length - 1]
  }
  return current === null ? newestPanelOf(next) : followPanel(prev, next, current)
}

export function followPanel(prev: PanelLayout, next: PanelLayout, id: string): string | null {
  if (isPanelOnShow(next, id)) return id
  const at = locate(prev, id)
  if (!at) return newestPanelOf(next)
  const before = new Set(panelIdsOf(prev))
  const opened = panelIdsOf(next).filter((other) => !before.has(other))
  if (opened.length === 1 && !locate(next, id)) return opened[0]
  for (const other of sectionAt(prev, at).ids) {
    const now = locate(next, other)
    if (now) return sectionAt(next, now).active
  }
  const sections = next.columns.flat()
  if (sections.length === 0) return null
  const index = prev.columns.slice(0, at.column).flat().length + at.row
  return sections[Math.max(0, Math.min(index, sections.length) - 1)].active
}

export function fullPanelLayout(path: string | null, panels: PanelLayout): PanelLayout {
  if (path === null || locate(panels, path)) return panels
  return { ...panels, columns: [[{ ids: [path], active: path }], ...panels.columns] }
}

export function canonicalPanelLayout(layout: PanelLayout, path: string | null): PanelLayout {
  if (path === null || soleFirstPanelOf(layout) !== path || layout.focused?.includes(path)) return layout
  const columns = layout.columns.slice(1)
  if (columns.length === 0) return NO_PANELS
  return layout.focused === undefined ? { columns } : { columns, focused: layout.focused }
}

export function isRoutePane(id: string): boolean {
  return isServerStreamId(id) || pagePathOf(id) !== null
}

export function routePaneAfter(
  prev: PanelLayout,
  next: PanelLayout,
  path: string,
  current: string | null
): string | null {
  if (locate(next, path)) return path
  const following = followCurrentPanel(prev, next, current)
  if (following !== null && isRoutePane(following)) return following
  const onShow = next.columns.flat().map((section) => section.active)
  return onShow.find(isRoutePane) ?? panelIdsOf(next).find(isRoutePane) ?? null
}

export function linkedPanelOf(
  current: PanelLayout,
  route: string | null,
  next: PanelLayout,
  path: string | null
): string | null {
  if (path === null || !isRoutePane(path)) return null
  if (path !== route) return path
  const held = panelIdsOf(current)
  const added = panelIdsOf(next).filter((id) => !held.includes(id))
  if (added.length > 0) return added.length === 1 ? added[0] : null
  const forward = next.columns
    .flat()
    .map((section) => section.active)
    .filter((id) => !isPanelOnShow(current, id))
  return forward.length === 1 ? forward[0] : null
}

export function panelSectionOf(layout: PanelLayout, id: string): PanelSection | null {
  const at = locate(layout, id)
  return at && sectionAt(layout, at)
}

export function isPanelOnShow(layout: PanelLayout, id: string): boolean {
  const at = locate(layout, id)
  return at !== null && sectionAt(layout, at).active === id
}
