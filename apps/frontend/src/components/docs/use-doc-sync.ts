import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { useQueryClient } from "@tanstack/react-query"
import * as Y from "yjs"
import { StreamErrorCodes } from "@threahq/types"
import { useSocket, useSocketReconnectCount } from "@/contexts"
import { docKeys } from "@/api/docs"
import { useCurrentWorkspaceUser } from "@/hooks"
import { useLatest } from "@/hooks/use-latest"
import { DocPresence } from "@/lib/docs/doc-presence"
import { DocSync, type DocSyncStatus } from "@/lib/docs/doc-sync"
import { registerOpenDoc } from "@/lib/docs/open-docs"
import { joinRoomWithAck } from "@/lib/socket-room"
import { useOptionalSyncEngine } from "@/sync/sync-engine"

interface DocSession {
  key: string
  ydoc: Y.Doc
  sync: DocSync
  presence: DocPresence
  loaded: Promise<void>
}

export type DocSyncView =
  | { phase: "loading" }
  | { phase: "error"; retry: () => void }
  | {
      phase: "ready"
      ydoc: Y.Doc
      presence: DocPresence
      flush: () => void
      joinCount: number
    }

const NO_SESSION_STATUS: DocSyncStatus = { phase: "loading" }
const noSubscription = () => () => {}

export function useDocSync(workspaceId: string, docId: string | null): DocSyncView {
  const [generation, setGeneration] = useState(0)
  const [created, setCreated] = useState<DocSession | null>(null)
  const [joinCount, setJoinCount] = useState(0)
  const key = `${workspaceId}:${docId}:${generation}`
  const session = docId && created?.key === key ? created : null

  const socket = useSocket()
  const latestSocket = useLatest(socket)
  const syncEngine = useOptionalSyncEngine()
  const latestSyncEngine = useLatest(syncEngine)
  const queryClient = useQueryClient()

  useEffect(() => (docId ? registerOpenDoc(docId) : undefined), [docId])

  useEffect(() => {
    if (!docId) return
    const ydoc = new Y.Doc()
    const sync = new DocSync({
      workspaceId,
      docId,
      ydoc,
      kickOperationQueue: () => latestSyncEngine()?.kickOperationQueue(),
      onSaved: () => void queryClient.invalidateQueries({ queryKey: docKeys.allBacklinks(workspaceId) }),
      onLost: () => {
        toast.error("Your last edits couldn't be kept", {
          description: "This browser could not store them to send later.",
        })
      },
      onRejected: (refusal) => {
        const readOnly = refusal.status === 403 || refusal.code === StreamErrorCodes.READ_ONLY
        toast.error(readOnly ? "You can't edit this doc" : "Your last edit couldn't be saved", {
          description: "The doc reloaded with the saved version.",
        })
        setGeneration((current) => current + 1)
      },
    })
    const presence = new DocPresence({
      ydoc,
      workspaceId,
      docId,
      send: (payload) => latestSocket()?.emit("doc:awareness", payload),
    })
    const onPageHide = () => {
      sync.queueUnsent()
      presence.withdraw()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") sync.queueUnsent()
    }
    const onOnline = () => {
      void sync.catchUp()
      void sync.flush()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    window.addEventListener("pagehide", onPageHide)
    window.addEventListener("pageshow", presence.restore)
    window.addEventListener("online", onOnline)
    setJoinCount(0)
    setCreated({ key, ydoc, sync, presence, loaded: sync.start() })
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange)
      window.removeEventListener("pagehide", onPageHide)
      window.removeEventListener("pageshow", presence.restore)
      window.removeEventListener("online", onOnline)
      presence.destroy()
      sync.stop()
      ydoc.destroy()
    }
  }, [workspaceId, docId, key, latestSocket, latestSyncEngine, queryClient])

  const viewer = useCurrentWorkspaceUser(workspaceId)
  const viewerId = viewer?.id
  const viewerName = viewer?.name
  useEffect(() => {
    session?.presence.setLocalUser(viewerId && viewerName ? { userId: viewerId, name: viewerName } : null)
  }, [session, viewerId, viewerName])

  useEffect(() => {
    if (!session || !socket) return
    socket.on("doc:awareness", session.presence.receive)
    return () => {
      socket.off("doc:awareness", session.presence.receive)
    }
  }, [session, socket])

  useEffect(() => {
    const eventSource = syncEngine?.getLiveEventSource() ?? socket
    if (!session || !eventSource) return
    eventSource.on("doc:updated", session.sync.receive)
    return () => {
      eventSource.off("doc:updated", session.sync.receive)
    }
  }, [session, socket, syncEngine])

  const reconnectCount = useSocketReconnectCount()
  useEffect(() => {
    if (!session || !socket || !docId) return
    const abortController = new AbortController()
    joinRoomWithAck(socket, `ws:${workspaceId}:stream:${docId}`, { signal: abortController.signal })
      .then(() => session.loaded)
      .then(() => {
        if (abortController.signal.aborted) return
        void session.sync.catchUp()
        void session.sync.flush()
        session.presence.resend()
        setJoinCount((count) => count + 1)
      })
      .catch((error: unknown) => {
        if (!abortController.signal.aborted) console.warn("Failed to join the doc room", { docId, error })
      })
    return () => abortController.abort()
  }, [session, socket, workspaceId, docId, reconnectCount])

  const status = useSyncExternalStore(
    session?.sync.subscribe ?? noSubscription,
    () => session?.sync.getStatus() ?? NO_SESSION_STATUS
  )

  const retry = useCallback(() => void session?.sync.retry(), [session])
  const flush = useCallback(() => void session?.sync.flush(), [session])

  if (!session || status.phase === "loading") return { phase: "loading" }
  if (status.phase === "error") return { phase: "error", retry }
  return { phase: "ready", ydoc: session.ydoc, presence: session.presence, flush, joinCount }
}
