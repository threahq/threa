import { useCallback, useEffect, useRef } from "react"
import { matchPath, type Location } from "react-router-dom"
import { toast } from "sonner"
import { ContextRefKinds, StreamTypes, draftStreamScope, type ContextRef } from "@threahq/types"
import { boardReplyDraftKey } from "@/lib/board/draft-keys"
import { useCreateStream } from "./use-streams"
import { buildAsideBag, buildViewportRef } from "@/lib/aside/snapshot"
import { asideHostKey, openAside } from "@/stores/aside-store"
import { capture } from "@/lib/analytics/posthog"
import { PANEL_PARAM, fullPanelLayout, panelIdsOf, parsePanelLayout } from "@/lib/panel-tabs"
import { pagePaneAt } from "@/lib/page-panes"
import { useLatestRoute } from "@/contexts"

function panesAt({ pathname, search }: Location): string[] | null {
  const path = matchPath("/w/:workspaceId/s/:streamId", pathname)?.params.streamId ?? pagePaneAt(pathname)
  if (path === null || path === undefined) return null
  return panelIdsOf(fullPanelLayout(path, parsePanelLayout(new URLSearchParams(search).get(PANEL_PARAM))))
}

export type AsideOrigin =
  | { kind: "stream"; hostStreamId: string; anchorId?: string }
  | { kind: "conversation"; hostStreamId: string; conversationId: string; anchorId?: string }

function findStreamScroller(streamId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-stream-scroller="${streamId}"]`)
}

function originScopeOf(origin: AsideOrigin): string {
  return origin.kind === "conversation"
    ? boardReplyDraftKey(origin.conversationId)
    : draftStreamScope(origin.hostStreamId)
}

function buildOriginRefs(origin: AsideOrigin): ContextRef[] {
  if (origin.kind === "conversation") {
    return [
      {
        kind: ContextRefKinds.CONVERSATION,
        conversationId: origin.conversationId,
        streamId: origin.hostStreamId,
        originMessageId: origin.anchorId,
      },
    ]
  }
  const scroller = findStreamScroller(origin.hostStreamId)
  const ref = scroller ? buildViewportRef(scroller, origin.hostStreamId) : null
  return ref ? [ref] : []
}

export function useOpenAside(workspaceId: string) {
  const { mutateAsync: createStream } = useCreateStream(workspaceId)
  const latestRoute = useLatestRoute()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  return useCallback(
    async (origin: AsideOrigin) => {
      capture("aside_opened", { kind: origin.kind })
      const hostKey = asideHostKey(latestRoute().location.pathname)
      const hostShown = panesAt(latestRoute().location)?.includes(origin.hostStreamId) ?? false
      const refs = buildOriginRefs(origin)
      let aside
      try {
        aside = await createStream({
          type: StreamTypes.ASIDE,
          parentStreamId: origin.hostStreamId,
          parentAnchorId: origin.anchorId,
          ...(origin.kind === "conversation" && { conversationId: origin.conversationId }),
          ...(refs.length > 0 && { contextBag: buildAsideBag(refs) }),
        })
      } catch (err) {
        toast.error("Couldn't open an aside. Please try again.")
        throw err
      }
      if (!mounted.current || asideHostKey(latestRoute().location.pathname) !== hostKey) return
      if (hostShown && !panesAt(latestRoute().location)?.includes(origin.hostStreamId)) return
      openAside({
        hostKey,
        hostStreamId: origin.hostStreamId,
        asideId: aside.id,
        originScope: originScopeOf(origin),
      })
    },
    [createStream, latestRoute]
  )
}

export interface ResumeAsideParams {
  asideId: string
  hostStreamId: string
  conversationId?: string
}

export function useResumeAside() {
  const latestRoute = useLatestRoute()
  return useCallback(
    (params: ResumeAsideParams) => {
      openAside({
        hostKey: asideHostKey(latestRoute().location.pathname),
        hostStreamId: params.hostStreamId,
        asideId: params.asideId,
        originScope: params.conversationId
          ? boardReplyDraftKey(params.conversationId)
          : draftStreamScope(params.hostStreamId),
      })
    },
    [latestRoute]
  )
}
