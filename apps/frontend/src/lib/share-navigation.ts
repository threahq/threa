import type { useLocation, useNavigate } from "react-router-dom"
import { afterOverlayHistory } from "@/components/ui/history-back-close"
import { panelIdsOf, type PanelLayout } from "@/lib/panel-tabs"

export function navigateAfterShareHandoff({
  workspaceId,
  targetStreamId,
  location,
  navigate,
  panel,
}: {
  workspaceId: string
  targetStreamId: string
  location: ReturnType<typeof useLocation>
  navigate: ReturnType<typeof useNavigate>
  panel: {
    phone: boolean
    hasTabs: boolean
    layout: PanelLayout
    setCurrentPane: (panelId: string) => void
    openPanel: (panelId: string) => void
  }
}): void {
  const targetPathname = `/w/${workspaceId}/s/${targetStreamId}`
  afterOverlayHistory(() => {
    if (panel.phone) {
      if (`${location.pathname}${location.search}` !== targetPathname) navigate(targetPathname)
    } else if (!panel.hasTabs) {
      if (location.pathname !== targetPathname) navigate(targetPathname)
    } else if (panelIdsOf(panel.layout).includes(targetStreamId)) panel.setCurrentPane(targetStreamId)
    else panel.openPanel(targetStreamId)
  })
}
