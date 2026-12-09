import { contextPanelOf, coverPaneOf, createContextPanelId, useDisplayedPanelLayout, usePanel } from "@/contexts"
import { isPanelOnShow, panelIdsOf } from "@/lib/panel-tabs"

export function useStreamContextToggle(streamId: string): [boolean, () => void] {
  const { layout } = usePanel()
  return usePaneToggle(contextPanelOf(layout, streamId), createContextPanelId(streamId))
}

export function usePaneToggle(openId: string | null, newId: string): [boolean, () => void] {
  const { layout, openPanel, closeTab, setCurrentPane } = usePanel()
  const screen = useDisplayedPanelLayout()
  const drawn = openId !== null && !panelIdsOf(screen).includes(openId)
  const host = drawn ? coverPaneOf(layout, openId) : openId
  const onShow =
    openId !== null &&
    host !== null &&
    isPanelOnShow(screen, host) &&
    (layout.focused === undefined || layout.focused.includes(openId))
  const toggle = () => {
    if (onShow) return closeTab(openId)
    if (openId && isPanelOnShow(layout, openId) && layout.focused === undefined) return setCurrentPane(openId)
    openPanel(openId ?? newId)
  }
  return [onShow, toggle]
}
