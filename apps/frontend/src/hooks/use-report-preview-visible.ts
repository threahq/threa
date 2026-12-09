import { useEffect, useRef } from "react"
import { reportPreviewHidden, reportPreviewVisible } from "@/lib/preview-visibility"

export function useReportPreviewVisible(params: {
  workspaceId: string | undefined
  previewId: string
  enabled: boolean
}): React.RefObject<HTMLDivElement | null> {
  const { workspaceId, previewId, enabled } = params
  const elementRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const element = elementRef.current
    if (!enabled || !workspaceId || !element || typeof IntersectionObserver === "undefined") return

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) reportPreviewVisible(workspaceId, previewId)
          else reportPreviewHidden(workspaceId, previewId)
        }
      },
      { threshold: 0.5 }
    )
    observer.observe(element)

    return () => {
      observer.disconnect()
      reportPreviewHidden(workspaceId, previewId)
    }
  }, [enabled, workspaceId, previewId])

  return elementRef
}
