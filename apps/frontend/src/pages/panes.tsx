import { useEffect } from "react"
import { useParams } from "react-router-dom"
import { panelIdsOf } from "@/lib/panel-tabs"
import { useStreamOrDraft, useStreamError, useTypeToFocus } from "@/hooks"
import { usePanel } from "@/contexts"
import { PagePanes } from "@/components/panes/page-panes"
import { StreamErrorView } from "@/components/stream-error-view"
import { getStreamName } from "@/lib/streams"
import { setPageStreamName } from "@/lib/page-title"

export function PanesPage() {
  const { workspaceId, streamId } = useParams<{ workspaceId: string; streamId?: string }>()
  const { stream, error } = useStreamOrDraft(workspaceId!, streamId ?? "", streamId !== undefined)
  const { layout } = usePanel()

  useTypeToFocus()

  const streamError = useStreamError(streamId, error)
  const pageError = panelIdsOf(layout).length === 1 ? streamError : null

  useEffect(() => {
    if (!stream) {
      setPageStreamName(null)
      return () => setPageStreamName(null)
    }
    setPageStreamName(getStreamName(stream))
    return () => setPageStreamName(null)
  }, [stream])

  if (!workspaceId) {
    return null
  }

  return (
    <PagePanes
      workspaceId={workspaceId}
      error={pageError && <StreamErrorView type={pageError.type} workspaceId={workspaceId} />}
    />
  )
}
