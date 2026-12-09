import { useCallback } from "react"
import type { AgentBlockData } from "@/components/timeline/agent-block-context"
import { newAsideDraftScope } from "@/lib/drafts/aside-scope"
import {
  asideOpenDraft,
  clearAsideAgentBlocks,
  closeAside,
  queueAsideAgentBlock,
  setAsideOpenDraft,
  useAsideOpenDraft,
  useAsidePendingAgentBlocks,
} from "@/stores/aside-store"
import { useHostComposerHandoff } from "@/hooks/use-host-composer-handoff"
import type { AsideDraftHandoff } from "@/hooks/use-aside-draft-actions"
import { useDeleteAsideDraft } from "./use-aside-drafts"

export interface AsideDraftSurface {
  openScope: string | null
  openDraft: (scope: string) => void
  closeDraft: () => void
  startDraft: () => void
  discardDraft: (scope: string) => void
  pendingAgentBlocks: AgentBlockData[]
  insertAgentBlock: (data: AgentBlockData) => void
  consumePendingAgentBlocks: () => void
  sendToComposer: (handoff: AsideDraftHandoff) => Promise<{ delivered: Promise<boolean> } | null>
}

export function useAsideDraftSurface(params: {
  workspaceId: string
  asideId: string
  hostStreamId: string
  originScope: string
}): AsideDraftSurface {
  const { workspaceId, asideId, hostStreamId, originScope } = params
  const openScope = useAsideOpenDraft(asideId)
  const pendingAgentBlocks = useAsidePendingAgentBlocks(asideId)

  const insertAgentBlock = useCallback(
    (data: AgentBlockData) => {
      queueAsideAgentBlock(asideId, data)
      setAsideOpenDraft(asideId, asideOpenDraft(asideId) ?? newAsideDraftScope(asideId))
    },
    [asideId]
  )
  const consumePendingAgentBlocks = useCallback(() => clearAsideAgentBlocks(asideId), [asideId])

  const handoff = useHostComposerHandoff(workspaceId)
  const sendToComposer = useCallback(
    async ({ content, attachments }: AsideDraftHandoff) => {
      const queued = await handoff({ hostStreamId, originScope, content, attachments })
      if (queued && !queued.navigated) closeAside()
      return queued
    },
    [handoff, hostStreamId, originScope]
  )

  const openDraft = useCallback((scope: string) => setAsideOpenDraft(asideId, scope), [asideId])
  const closeDraft = useCallback(() => setAsideOpenDraft(asideId, null), [asideId])
  const startDraft = useCallback(() => setAsideOpenDraft(asideId, newAsideDraftScope(asideId)), [asideId])

  const deleteDraft = useDeleteAsideDraft(workspaceId)
  const discardDraft = useCallback(
    (scope: string) => {
      if (asideOpenDraft(asideId) === scope) {
        setAsideOpenDraft(asideId, null)
        clearAsideAgentBlocks(asideId)
      }
      void deleteDraft(scope)
    },
    [asideId, deleteDraft]
  )

  return {
    openScope,
    openDraft,
    closeDraft,
    startDraft,
    discardDraft,
    pendingAgentBlocks,
    insertAgentBlock,
    consumePendingAgentBlocks,
    sendToComposer,
  }
}
