import { useSyncExternalStore } from "react"
import { matchPath } from "react-router-dom"
import { parseAsidePanel } from "@/contexts"
import { closePanelTab, panelIdsOf, primaryPanelOf, soleFirstPanelOf, type PanelLayout } from "@/lib/panel-tabs"
import type { AgentBlockData } from "@/components/timeline/agent-block-context"

export type AsideSheetDetent = "peek" | "full"

export interface OpenAsideState {
  hostKey: string
  hostStreamId: string
  asideId: string
  originScope: string
}

export function asideHostKey(pathname: string): string {
  const streamPage = matchPath("/w/:workspaceId/s/:streamId", pathname)
  return streamPage ? `/w/${streamPage.params.workspaceId}/s` : pathname
}

export function withoutAsidePanes(layout: PanelLayout): PanelLayout {
  return panelIdsOf(layout)
    .filter((pane) => parseAsidePanel(pane) !== null)
    .reduce(closePanelTab, layout)
}

export function asidePaneOf(layout: PanelLayout, hostStreamId: string, tabbed: boolean): string | null {
  const shown = withoutAsidePanes(layout)
  const sole = tabbed ? soleFirstPanelOf(shown) : null
  const pane = primaryPanelOf(sole === null ? shown : closePanelTab(shown, sole))
  return pane !== hostStreamId ? pane : null
}

export const ASIDE_DRAFT_MIN_HEIGHT = 180
export const ASIDE_DRAFT_DEFAULT_HEIGHT = 320

let state: OpenAsideState | null = null
const listeners = new Set<() => void>()
let sheetDetent: AsideSheetDetent = "peek"
const openDraftByAside = new Map<string, string>()
const pendingAgentBlocksByAside = new Map<string, AgentBlockData[]>()
const draftHeightByAside = new Map<string, number>()
const trayExpandedByAside = new Map<string, boolean>()

function emit(): void {
  for (const listener of listeners) listener()
}

function setState(next: OpenAsideState | null): void {
  state = next
  emit()
}

export function getAsideState(): OpenAsideState | null {
  return state
}

export function openAside(next: OpenAsideState): void {
  sheetDetent = "peek"
  setState(next)
}

export function getAsideSheetDetent(): AsideSheetDetent {
  return sheetDetent
}

export function setAsideSheetDetent(detent: AsideSheetDetent): void {
  if (sheetDetent === detent) return
  sheetDetent = detent
  emit()
}

export function useAsideSheetDetent(): AsideSheetDetent {
  return useSyncExternalStore(
    subscribe,
    () => sheetDetent,
    () => sheetDetent
  )
}

export function closeAside(): void {
  if (!state) return
  pendingAgentBlocksByAside.delete(state.asideId)
  setState(null)
}

export function dropAsideForHost(hostKey: string): void {
  if (state?.hostKey !== hostKey) return
  setState(null)
}

export function dropAsideForHostStream(hostKey: string, hostStreamId: string): void {
  if (state?.hostKey !== hostKey || state.hostStreamId !== hostStreamId) return
  setState(null)
}

export function resetAsideStoreCache(): void {
  sheetDetent = "peek"
  openDraftByAside.clear()
  pendingAgentBlocksByAside.clear()
  draftHeightByAside.clear()
  trayExpandedByAside.clear()
  setState(null)
}

export function asideOpenDraft(asideId: string): string | null {
  return openDraftByAside.get(asideId) ?? null
}

export function setAsideOpenDraft(asideId: string, scope: string | null): void {
  if (scope) openDraftByAside.set(asideId, scope)
  else openDraftByAside.delete(asideId)
  emit()
}

export function useAsideOpenDraft(asideId: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => asideOpenDraft(asideId),
    () => asideOpenDraft(asideId)
  )
}

const NO_PENDING_BLOCKS: AgentBlockData[] = []

function asidePendingAgentBlocks(asideId: string): AgentBlockData[] {
  return pendingAgentBlocksByAside.get(asideId) ?? NO_PENDING_BLOCKS
}

export function queueAsideAgentBlock(asideId: string, block: AgentBlockData): void {
  pendingAgentBlocksByAside.set(asideId, [...asidePendingAgentBlocks(asideId), block])
  emit()
}

export function clearAsideAgentBlocks(asideId: string): void {
  if (!pendingAgentBlocksByAside.delete(asideId)) return
  emit()
}

export function asidePendingAgentBlocksForTest(asideId: string): AgentBlockData[] {
  return asidePendingAgentBlocks(asideId)
}

export function useAsidePendingAgentBlocks(asideId: string): AgentBlockData[] {
  return useSyncExternalStore(
    subscribe,
    () => asidePendingAgentBlocks(asideId),
    () => asidePendingAgentBlocks(asideId)
  )
}

function asideDraftHeight(asideId: string): number {
  return draftHeightByAside.get(asideId) ?? ASIDE_DRAFT_DEFAULT_HEIGHT
}

export function setAsideDraftHeight(asideId: string, height: number): void {
  draftHeightByAside.set(asideId, Math.max(ASIDE_DRAFT_MIN_HEIGHT, Math.round(height)))
  emit()
}

export function useAsideDraftHeight(asideId: string): number {
  return useSyncExternalStore(
    subscribe,
    () => asideDraftHeight(asideId),
    () => asideDraftHeight(asideId)
  )
}

function asideTrayExpanded(asideId: string): boolean {
  return trayExpandedByAside.get(asideId) ?? false
}

export function setAsideTrayExpanded(asideId: string, expanded: boolean): void {
  trayExpandedByAside.set(asideId, expanded)
  emit()
}

export function useAsideTrayExpanded(asideId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => asideTrayExpanded(asideId),
    () => asideTrayExpanded(asideId)
  )
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAsideState(): OpenAsideState | null {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state
  )
}

export function useAsideForHost(hostKey: string): OpenAsideState | null {
  const current = useAsideState()
  return current?.hostKey === hostKey ? current : null
}
