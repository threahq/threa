import { useCallback } from "react"
import { useNavigate } from "react-router-dom"
import { draftStreamScope, type JSONContent } from "@threahq/types"
import type { DraftAttachment } from "@/db"
import { hasShareHandoffTaker, queueContentHandoff } from "@/stores/composer-handoff-store"
import { setComposerTarget } from "./use-composer-target"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"

function hostComposerMounted(hostStreamId: string): boolean {
  return document.querySelector(`[data-stream-scroller="${hostStreamId}"]`) !== null
}

export function useHostComposerHandoff(workspaceId: string) {
  const navigate = useNavigate()
  return useCallback(
    async (params: {
      hostStreamId: string
      originScope: string
      content: JSONContent[]
      attachments?: DraftAttachment[]
    }): Promise<{ delivered: Promise<boolean>; navigated: boolean } | null> => {
      const attachments = params.attachments ?? []
      if (params.content.length === 0 && attachments.length === 0) return null
      const hostScope = draftStreamScope(params.hostStreamId)
      if (params.originScope !== hostScope) {
        const board = parseBoardDraftKey(params.originScope)
        if (board?.kind !== "reply") return null
        if (hasShareHandoffTaker(workspaceId, params.originScope)) {
          const queued = queueContentHandoff(workspaceId, params.originScope, params.content, attachments)
          return { ...queued, navigated: false }
        }
        await setComposerTarget(workspaceId, hostScope, params.originScope)
      }
      const queued = queueContentHandoff(workspaceId, params.hostStreamId, params.content, attachments)
      const navigated = !hostComposerMounted(params.hostStreamId)
      if (navigated) navigate(`/w/${workspaceId}/s/${params.hostStreamId}`)
      return { ...queued, navigated }
    },
    [workspaceId, navigate]
  )
}
