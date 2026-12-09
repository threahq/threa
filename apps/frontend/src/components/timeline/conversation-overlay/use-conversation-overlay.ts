import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import type { ConversationWithStaleness } from "@threahq/types"
import {
  useConversations,
  useReassignConversationMessage,
  useReassignMessagesToConversation,
} from "@/hooks/use-conversations"
import { buildConversationOverlayModel, type ConversationOverlayContext } from "./model"

export interface ConversationOverlayState {
  context: ConversationOverlayContext | undefined
  inViewConversations: ConversationWithStaleness[]
}

export function useConversationOverlay({
  workspaceId,
  streamId,
  enabled,
}: {
  workspaceId: string
  streamId: string
  enabled: boolean
}): ConversationOverlayState {
  const { conversations } = useConversations(workspaceId, streamId, { enabled })
  const [focusedConversationId, setFocusedConversationId] = useState<string | null>(null)
  const reassign = useReassignConversationMessage(workspaceId, streamId)
  const reassignToNew = useReassignMessagesToConversation(workspaceId, streamId)

  useEffect(() => {
    setFocusedConversationId(null)
  }, [enabled, streamId])

  const model = useMemo(() => buildConversationOverlayModel(conversations, streamId), [conversations, streamId])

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

  return { context, inViewConversations }
}
