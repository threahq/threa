import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { usePanel } from "@/contexts"
import { primaryPanelOf } from "@/lib/panel-tabs"
import { CONVERSATION_OVERLAY_COVER } from "@/lib/covers"
import { useCoverClose } from "@/hooks/use-cover-close"
import { formatISODate } from "@/lib/dates"
import { EVENT_PAGE_SIZE } from "@/lib/constants"
import {
  useConversations,
  useConversationsById,
  useReassignConversationMessage,
  useReassignMessagesToConversation,
} from "@/hooks/use-conversations"
import { useConversationMap } from "@/hooks/use-conversation-map"
import {
  buildConversationOverlayModel,
  conversationsActiveOn,
  streamDays,
  type ConversationOverlayContext,
  type OverlayConversation,
} from "./model"

export interface LoadedTimelineMessage {
  messageId: string
  createdAt: string
}

export type ConversationListStatus = "pending" | "error" | "ready"

export interface ConversationOverlayList {
  status: ConversationListStatus
  retry: () => void
  inViewIds: ReadonlySet<string>
  loadedConversationIds: ReadonlySet<string>
}

export interface ConversationOverlayState {
  context: ConversationOverlayContext | undefined
  inViewConversations: OverlayConversation[]
  list: ConversationOverlayList
}

const NO_LOADED_MESSAGES: readonly LoadedTimelineMessage[] = []

const [CONVERSATION_OVERLAY_PARAM] = CONVERSATION_OVERLAY_COVER

export function useConversationOverlayParam(streamId: string): {
  owned: boolean
  on: boolean
  setOn: (on: boolean) => void
} {
  const [searchParams, setSearchParams] = useSearchParams()
  const { layout: panelLayout } = usePanel()
  const close = useCoverClose(CONVERSATION_OVERLAY_COVER)
  const owned = primaryPanelOf(panelLayout) === streamId
  const setOn = useCallback(
    (on: boolean) => {
      if (!on) {
        close()
        return
      }
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set(CONVERSATION_OVERLAY_PARAM, "on")
        return next
      })
    },
    [close, setSearchParams]
  )
  return { owned, on: owned && searchParams.get(CONVERSATION_OVERLAY_PARAM) === "on", setOn }
}

export function useConversationOverlay({
  workspaceId,
  streamId,
  enabled,
  loadedMessages = NO_LOADED_MESSAGES,
}: {
  workspaceId: string
  streamId: string
  enabled: boolean
  loadedMessages?: readonly LoadedTimelineMessage[]
}): ConversationOverlayState {
  const { conversations: listed } = useConversations(workspaceId, streamId, { enabled })
  const {
    map,
    mapPending,
    error: mapError,
    refetch: refetchMap,
  } = useConversationMap(workspaceId, streamId, { enabled })
  const [focusedConversationId, setFocusedConversationId] = useState<string | null>(null)
  const reassign = useReassignConversationMessage(workspaceId, streamId)
  const reassignToNew = useReassignMessagesToConversation(workspaceId, streamId)

  useEffect(() => {
    setFocusedConversationId(null)
  }, [enabled, streamId])

  const loadedDays = useMemo(
    () => new Set(loadedMessages.map((message) => formatISODate(new Date(message.createdAt)))),
    [loadedMessages]
  )
  const unresolvedIds = useMemo(
    () => conversationsActiveOn(streamDays(map, streamId), loadedDays, new Set(listed.map((c) => c.id))),
    [map, streamId, loadedDays, listed]
  )
  const resolved = useConversationsById(workspaceId, unresolvedIds, { enabled })

  const model = useMemo(
    () =>
      buildConversationOverlayModel({
        streamId,
        map,
        listed,
        resolved,
        mapPending,
        recentMessageBudget: EVENT_PAGE_SIZE,
      }),
    [streamId, map, listed, resolved, mapPending]
  )

  const loadedConversationKey = useMemo(() => {
    const ids = new Set<string>()
    for (const message of loadedMessages) {
      const conversationId = model.conversationIdByMessageId.get(message.messageId)
      if (conversationId) ids.add(conversationId)
    }
    return [...ids].sort().join(",")
  }, [loadedMessages, model])
  const loadedConversationIds = useMemo<ReadonlySet<string>>(
    () => new Set(loadedConversationKey ? loadedConversationKey.split(",") : []),
    [loadedConversationKey]
  )

  const observerRef = useRef<IntersectionObserver | null>(null)
  const conversationByElement = useRef(new Map<Element, string>())
  const visibleElements = useRef(new Set<Element>())
  const inViewKeyRef = useRef("")
  const [inViewIds, setInViewIds] = useState<ReadonlySet<string>>(() => new Set())

  const recomputeInView = useCallback(() => {
    const ids = new Set<string>()
    for (const element of visibleElements.current) {
      const conversationId = conversationByElement.current.get(element)
      if (conversationId) ids.add(conversationId)
    }
    const key = [...ids].sort().join("|")
    if (key === inViewKeyRef.current) return
    inViewKeyRef.current = key
    setInViewIds(ids)
  }, [])

  useEffect(() => {
    if (!enabled) return
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visibleElements.current.add(entry.target)
        else visibleElements.current.delete(entry.target)
      }
      recomputeInView()
    })
    observerRef.current = observer
    for (const element of conversationByElement.current.keys()) observer.observe(element)
    return () => {
      observer.disconnect()
      observerRef.current = null
      visibleElements.current.clear()
      inViewKeyRef.current = ""
      setInViewIds(new Set())
    }
  }, [enabled, recomputeInView])

  const observeRow = useCallback(
    (element: HTMLElement, conversationId: string) => {
      conversationByElement.current.set(element, conversationId)
      observerRef.current?.observe(element)
      return () => {
        observerRef.current?.unobserve(element)
        conversationByElement.current.delete(element)
        visibleElements.current.delete(element)
        recomputeInView()
      }
    },
    [recomputeInView]
  )

  const onToggleFocus = useCallback((conversationId: string) => {
    setFocusedConversationId((previous) => (previous === conversationId ? null : conversationId))
  }, [])

  const [pendingMessageIds, setPendingMessageIds] = useState<ReadonlySet<string>>(() => new Set())

  const { mutate: mutateReassign } = reassign
  const { mutate: mutateReassignToNew } = reassignToNew
  const onReassignMessage = useCallback(
    (messageId: string, toConversationId: string | null) => {
      setPendingMessageIds((previous) => new Set(previous).add(messageId))
      const clearPending = () =>
        setPendingMessageIds((previous) => {
          const next = new Set(previous)
          next.delete(messageId)
          return next
        })
      if (toConversationId === null) {
        mutateReassignToNew(
          { messageIds: [messageId], targetConversationId: null },
          {
            onError: () => toast.error("Couldn't move the message to a new conversation"),
            onSettled: clearPending,
          }
        )
        return
      }
      mutateReassign(
        { messageId, toConversationId },
        {
          onError: () => toast.error("Couldn't move the message to that conversation"),
          onSettled: clearPending,
        }
      )
    },
    [mutateReassign, mutateReassignToNew]
  )

  const context = useMemo(
    () =>
      enabled
        ? { model, focusedConversationId, onToggleFocus, onReassignMessage, pendingMessageIds, observeRow }
        : undefined,
    [enabled, model, focusedConversationId, onToggleFocus, onReassignMessage, pendingMessageIds, observeRow]
  )

  const inViewConversations = useMemo(
    () => (enabled ? model.conversations.filter((c) => inViewIds.has(c.id) || c.id === focusedConversationId) : []),
    [enabled, model, inViewIds, focusedConversationId]
  )

  let status: ConversationListStatus = "ready"
  if (map === undefined) status = mapPending || !mapError ? "pending" : "error"
  const retry = useCallback(() => void refetchMap(), [refetchMap])
  const list = useMemo(
    () => ({ status, retry, inViewIds, loadedConversationIds }),
    [status, retry, inViewIds, loadedConversationIds]
  )

  return { context, inViewConversations, list }
}
