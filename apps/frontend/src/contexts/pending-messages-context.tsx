import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react"
import { db, type CachedEvent } from "@/db"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { unstampedMarkdown } from "@/lib/display-stamps"
import { ConversationIntents, type JSONContent } from "@threahq/types"
import { deleteOptimisticBoardPost } from "@/stores/board-store"
import { revokeOptimisticRailEvent } from "@/hooks/use-board-card-messages"
import { createSelectorContext } from "@/lib/selector-context"

type MessageStatus = "pending" | "failed" | "editing"
type PreEditStatus = "pending" | "failed"

interface EditSession {
  preEditStatus: PreEditStatus
  enqueue: boolean
}

interface PendingMessagesContextValue {
  markPending: (id: string) => void
  publishOptimisticEvent: (event: CachedEvent) => void
  replaceOptimisticEvent: (event: CachedEvent) => void
  revokeOptimisticEvent: (id: string) => void
  clearOptimisticEvents: (streamId: string) => void
  markFailed: (id: string) => void
  markSent: (id: string) => void
  markEditing: (id: string) => Promise<void>
  isEditingEnqueued: (id: string) => boolean
  saveEditedMessage: (id: string, contentJson: JSONContent, options: { enqueue: boolean }) => Promise<void>
  cancelEditing: (id: string) => Promise<void>
  retryMessage: (id: string, patch?: Record<string, unknown>) => Promise<void>
  deleteMessage: (workspaceId: string, id: string) => Promise<void>
  notifyQueue: () => void
  registerQueueNotify: (fn: (() => void) | null) => void
}

const PendingMessagesContext = createContext<PendingMessagesContextValue | null>(null)
const PendingStatusContext = createSelectorContext<(id: string) => MessageStatus | null>(() => null)

type OptimisticEventsByStream = ReadonlyMap<string, readonly CachedEvent[]>
const NO_OPTIMISTIC_EVENTS: readonly CachedEvent[] = []
const OptimisticEventsContext = createSelectorContext<OptimisticEventsByStream>(new Map())

function withoutOptimisticEvent(byStream: OptimisticEventsByStream, id: string): OptimisticEventsByStream {
  for (const [streamId, events] of byStream) {
    if (!events.some((event) => event.id === id)) continue
    const next = new Map(byStream)
    const rest = events.filter((event) => event.id !== id)
    if (rest.length > 0) next.set(streamId, rest)
    else next.delete(streamId)
    return next
  }
  return byStream
}

interface PendingMessagesProviderProps {
  children: ReactNode
}

export function PendingMessagesProvider({ children }: PendingMessagesProviderProps) {
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set())
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set())
  const [editingIds, setEditingIds] = useState<Map<string, EditSession>>(new Map())
  const [optimisticEvents, setOptimisticEvents] = useState<OptimisticEventsByStream>(new Map())
  const queueNotifyRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const pending = await db.events.where("_status").equals("pending").toArray()
        const failed = await db.events.where("_status").equals("failed").toArray()
        const editing = await db.events.where("_status").equals("editing").toArray()
        if (pending.length > 0) setPendingIds(new Set(pending.map((event) => event.id)))
        if (failed.length > 0) setFailedIds(new Set(failed.map((event) => event.id)))
        if (editing.length > 0) {
          const restoredPendingIds = new Set<string>()
          const restoredFailedIds = new Set<string>()

          await db.transaction("rw", db.pendingMessages, db.events, async () => {
            for (const { id, workspaceId } of editing) {
              const pendingMessage = await db.pendingMessages.get(id)
              const preEditStatus = pendingMessage?.preEditStatus ?? "pending"

              type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
              await (db.pendingMessages.update as unknown as UpdateFn)(id, {
                status: undefined,
                preEditStatus: undefined,
              })
              await db.events.update([workspaceId, id], { _status: preEditStatus })

              if (preEditStatus === "failed") {
                restoredFailedIds.add(id)
              } else {
                restoredPendingIds.add(id)
              }
            }
          })

          setPendingIds((prev) => new Set([...prev, ...restoredPendingIds]))
          setFailedIds((prev) => new Set([...prev, ...restoredFailedIds]))
          setEditingIds(new Map())
          if (restoredPendingIds.size > 0) {
            setTimeout(() => queueNotifyRef.current?.(), 0)
          }
        }
      } catch {}
    })()
  }, [])

  const getStatus = useCallback(
    (id: string): MessageStatus | null => {
      if (editingIds.has(id)) return "editing"
      if (pendingIds.has(id)) return "pending"
      if (failedIds.has(id)) return "failed"
      return null
    },
    [pendingIds, failedIds, editingIds]
  )

  const publishOptimisticEvent = useCallback((event: CachedEvent) => {
    setOptimisticEvents((prev) => new Map(prev).set(event.streamId, [...(prev.get(event.streamId) ?? []), event]))
  }, [])

  const replaceOptimisticEvent = useCallback((event: CachedEvent) => {
    setOptimisticEvents((prev) => {
      const published = prev.get(event.streamId)
      if (!published?.some((row) => row.id === event.id)) return prev
      return new Map(prev).set(
        event.streamId,
        published.map((row) => (row.id === event.id ? event : row))
      )
    })
  }, [])

  const revokeOptimisticEvent = useCallback((id: string) => {
    setOptimisticEvents((prev) => withoutOptimisticEvent(prev, id))
  }, [])

  const clearOptimisticEvents = useCallback((streamId: string) => {
    setOptimisticEvents((prev) => {
      if (!prev.has(streamId)) return prev
      const next = new Map(prev)
      next.delete(streamId)
      return next
    })
  }, [])

  const markPending = useCallback((id: string) => {
    setPendingIds((prev) => new Set(prev).add(id))
    setFailedIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setEditingIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }, [])

  const markFailed = useCallback((id: string) => {
    setFailedIds((prev) => new Set(prev).add(id))
    setPendingIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setEditingIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }, [])

  const markSent = useCallback((id: string) => {
    setPendingIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setFailedIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setEditingIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }, [])

  const notifyQueue = useCallback(() => {
    queueNotifyRef.current?.()
  }, [])

  const registerQueueNotify = useCallback((fn: (() => void) | null) => {
    if (process.env.NODE_ENV !== "production" && fn && queueNotifyRef.current) {
      console.warn("registerQueueNotify: overwriting an existing callback — only one queue processor should be mounted")
    }
    queueNotifyRef.current = fn
  }, [])

  const markEditing = useCallback(async (id: string) => {
    const existing = await db.pendingMessages.get(id)
    if (!existing) return

    if (existing.status === "editing") return

    const preEditStatus = await db.transaction("rw", db.pendingMessages, db.events, async () => {
      const event = await db.events.get([existing.workspaceId, id])
      const status: PreEditStatus = event?._status === "failed" ? "failed" : "pending"

      type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
      await (db.pendingMessages.update as unknown as UpdateFn)(id, { status: "editing", preEditStatus: status })
      await db.events.update([existing.workspaceId, id], { _status: "editing", _preEditStatus: status })
      return status
    })

    setEditingIds((prev) => new Map(prev).set(id, { preEditStatus, enqueue: existing.enqueue === true }))
    setPendingIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setFailedIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const isEditingEnqueued = useCallback((id: string) => editingIds.get(id)?.enqueue === true, [editingIds])

  const saveEditedMessage = useCallback(
    async (id: string, contentJson: JSONContent, { enqueue }: { enqueue: boolean }) => {
      const contentMarkdown = serializeToMarkdown(contentJson).trim()

      const updated = await db.transaction("rw", db.pendingMessages, db.events, async () => {
        const existing = await db.pendingMessages.get(id)
        if (!existing) return false

        type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
        await (db.pendingMessages.update as unknown as UpdateFn)(id, {
          content: contentMarkdown,
          contentJson,
          status: undefined,
          preEditStatus: undefined,
          retryCount: 0,
          retryAfter: 0,
          terminalFailure: undefined,
          enqueue: enqueue || undefined,
          ...(unstampedMarkdown(contentJson) !==
            (existing.contentJson ? unstampedMarkdown(existing.contentJson) : existing.content.trim()) && {
            confirmedPrivacyWarning: undefined,
          }),
        })

        const event = await db.events.get([existing.workspaceId, id])
        if (event) {
          const payload = event.payload as Record<string, unknown>
          await db.events.put({
            ...event,
            payload: { ...payload, contentMarkdown, contentJson },
            _status: "pending",
          })
        }
        return true
      })

      if (!updated) return

      setPendingIds((prev) => new Set(prev).add(id))
      setEditingIds((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
      notifyQueue()
    },
    [notifyQueue]
  )

  const cancelEditing = useCallback(
    async (id: string) => {
      const preEditStatus: PreEditStatus = editingIds.get(id)?.preEditStatus ?? "pending"

      const restored = await db.transaction("rw", db.pendingMessages, db.events, async () => {
        const existing = await db.pendingMessages.get(id)
        if (!existing) return false

        type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
        await (db.pendingMessages.update as unknown as UpdateFn)(id, { status: undefined, preEditStatus: undefined })
        await db.events.update([existing.workspaceId, id], { _status: preEditStatus })
        return true
      })

      if (!restored) return

      setEditingIds((prev) => {
        const next = new Map(prev)
        next.delete(id)
        return next
      })
      if (preEditStatus === "failed") {
        setFailedIds((prev) => new Set(prev).add(id))
      } else {
        setPendingIds((prev) => new Set(prev).add(id))
        notifyQueue()
      }
    },
    [editingIds, notifyQueue]
  )

  const retryMessage = useCallback(
    async (id: string, patch?: Record<string, unknown>) => {
      const existing = await db.pendingMessages.get(id)
      if (!existing) return

      type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
      await (db.pendingMessages.update as unknown as UpdateFn)(id, {
        retryCount: 0,
        retryAfter: 0,
        status: undefined,
        terminalFailure: undefined,
        ...patch,
      })
      await db.events.update([existing.workspaceId, id], { _status: "pending" })
      markPending(id)
      notifyQueue()
    },
    [markPending, notifyQueue]
  )

  const deleteMessage = useCallback(async (workspaceId: string, id: string) => {
    const pending = await db.pendingMessages.get(id)
    await db.transaction("rw", db.pendingMessages, db.events, async () => {
      await db.pendingMessages.delete(id)
      await db.events.delete([workspaceId, id])
    })
    revokeOptimisticRailEvent(id)
    setOptimisticEvents((prev) => withoutOptimisticEvent(prev, id))
    if (pending?.conversation?.intent === ConversationIntents.NEW && pending.conversation.conversationId) {
      await deleteOptimisticBoardPost(pending.workspaceId, pending.conversation.conversationId)
    }
    setPendingIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setFailedIds((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setEditingIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }, [])

  const value = useMemo(
    () => ({
      markPending,
      publishOptimisticEvent,
      replaceOptimisticEvent,
      revokeOptimisticEvent,
      clearOptimisticEvents,
      markFailed,
      markSent,
      markEditing,
      isEditingEnqueued,
      saveEditedMessage,
      cancelEditing,
      retryMessage,
      deleteMessage,
      notifyQueue,
      registerQueueNotify,
    }),
    [
      markPending,
      publishOptimisticEvent,
      replaceOptimisticEvent,
      revokeOptimisticEvent,
      clearOptimisticEvents,
      markFailed,
      markSent,
      markEditing,
      isEditingEnqueued,
      saveEditedMessage,
      cancelEditing,
      retryMessage,
      deleteMessage,
      notifyQueue,
      registerQueueNotify,
    ]
  )

  return (
    <PendingMessagesContext.Provider value={value}>
      <PendingStatusContext.Provider value={getStatus}>
        <OptimisticEventsContext.Provider value={optimisticEvents}>{children}</OptimisticEventsContext.Provider>
      </PendingStatusContext.Provider>
    </PendingMessagesContext.Provider>
  )
}

export function usePendingMessages(): PendingMessagesContextValue {
  const context = useContext(PendingMessagesContext)
  if (!context) {
    throw new Error("usePendingMessages must be used within a PendingMessagesProvider")
  }
  return context
}

export function usePendingMessageStatus(id: string): MessageStatus | null {
  return PendingStatusContext.useSelector((getStatus) => getStatus(id))
}

export function useOptimisticEvents(streamId: string): readonly CachedEvent[] {
  return OptimisticEventsContext.useSelector((byStream) => byStream.get(streamId) ?? NO_OPTIMISTIC_EVENTS)
}
