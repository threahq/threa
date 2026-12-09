import { useOptionalPanel } from "@/contexts"

export function useDocHref(workspaceId: string | undefined, docId: string | undefined): string | null {
  const panel = useOptionalPanel()
  if (!workspaceId || !docId) return null
  return panel ? panel.getPanelUrl(docId) : `/w/${workspaceId}/s/${docId}`
}
