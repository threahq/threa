export const MIN_TAB_WIDTH = 96
export const MORE_TABS_WIDTH = 48
export const TAB_ACTIONS_WIDTH = 36

export function tabRowReserve(tabs: number): number {
  return Math.min(tabs, 2) * MIN_TAB_WIDTH + (tabs > 2 ? MORE_TABS_WIDTH : 0)
}

export interface PanelTabFit {
  labels: boolean
  visible: number
  compact: boolean
}

export function fitPanelTabs(
  room: number,
  tabs: number,
  activeWidth: number,
  labelsWidth: number,
  actionsWidth = 0
): PanelTabFit {
  const tabRoom = room - actionsWidth
  const labels = activeWidth + (tabs - 1) * MIN_TAB_WIDTH + labelsWidth <= tabRoom
  if (labels || tabs * MIN_TAB_WIDTH <= tabRoom) return { labels, visible: tabs, compact: false }
  const fitting = Math.floor((tabRoom - MORE_TABS_WIDTH) / MIN_TAB_WIDTH)
  return { labels: false, visible: Math.max(1, Math.min(tabs - 1, fitting)), compact: fitting < 1 }
}

export function splitVisibleTabs(
  ids: readonly string[],
  active: string | null,
  visible: number
): { shown: string[]; folded: string[] } {
  const shown = ids.slice(0, visible)
  if (active !== null && ids.includes(active) && !shown.includes(active)) shown[visible - 1] = active
  return { shown, folded: ids.filter((id) => !shown.includes(id)) }
}
