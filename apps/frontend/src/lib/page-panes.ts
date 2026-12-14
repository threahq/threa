import { matchPath } from "react-router-dom"
import { isPagePane } from "./stream-ids"

export const PAGE_PANES = {
  "/drafts": "Drafts",
  "/saved/:tab?": "Saved",
  "/streams/:tab?": "Streams",
  "/scheduled/:tab?": "Scheduled",
  "/board": "Board",
  "/activity/:filter?": "Activity",
  "/search": "Search",
  "/memory": "Memory",
  "/labels": "Labels",
  "/labels/:labelId": "Label",
  "/files": "Files",
  "/docs": "Docs",
  "/agenda": "Agent agenda",
  "/new": "New message",
} as const

export type PagePanePattern = keyof typeof PAGE_PANES

const PAGE_PREFIX = "page:"

function patternOf(path: string): PagePanePattern | null {
  return (Object.keys(PAGE_PANES) as PagePanePattern[]).find((pattern) => matchPath(pattern, path)) ?? null
}

export function pagePaneAt(pathname: string): string | null {
  const match = matchPath("/w/:workspaceId/*", pathname)
  const path = `/${match?.params["*"] ?? ""}`.replace(/(.)\/$/, "$1")
  if (!match || patternOf(path) === null) return null
  return `${PAGE_PREFIX}${path.slice(1)}`
}

export function pagePathOf(panelId: string): string | null {
  if (!panelId.startsWith(PAGE_PREFIX)) return null
  const path = `/${panelId.slice(PAGE_PREFIX.length)}`
  return patternOf(path) === null ? null : path
}

export function pagePatternOf(panelId: string): PagePanePattern | null {
  const path = pagePathOf(panelId)
  return path === null ? null : patternOf(path)
}

export function pageTitleOf(panelId: string): string | null {
  const pattern = pagePatternOf(panelId)
  return pattern === null ? null : PAGE_PANES[pattern]
}

export function isPinnedPagePane(panelId: string): boolean {
  return isPagePane(panelId) && pagePathOf(panelId) === null
}
