import { createContext, useContext, useEffect, useState, useRef, useMemo, type ReactNode } from "react"
import { io, Socket } from "socket.io-client"
import {
  ACCOUNT_ASSERTION_SOCKET_FIELD,
  AuthErrorCodes,
  HEARTBEAT_INTERACTION_THROTTLE_MS,
  PERIODIC_HEARTBEAT_INTERVAL_MS,
} from "@threahq/types"
import { api } from "@/api/client"
import { useAccountScopeOptional } from "@/auth/account-scope"
import { getAssertedAccount, reportAccountMismatch } from "@/api/account-assertion"
import { getCachedWsConfig, setCachedWsConfig } from "@/lib/cached-ws-config"
import { setPreviewVisibilityEmitter } from "@/lib/preview-visibility"
import { buildHeartbeatPayload } from "@/lib/device"
import { getOpenDocIds, subscribeOpenDocs } from "@/lib/docs/open-docs"
import { useWorkspaceUserPreferences } from "@/stores/workspace-store"
import { usePageActivity } from "@/hooks/use-page-activity"
import { usePageInteraction } from "@/hooks/use-page-interaction"
import { useSwPresence } from "@/hooks/use-sw-presence"
import {
  createDiagnosticId,
  flushConnectivityDiagnostics,
  recordConnectivityEvent,
  setSocketDiagnosticContext,
} from "@/lib/connectivity-diagnostics/facade"
import {
  restoreConnectivityDiagnostics,
  runConnectivityDiagnosticsMaintenance,
  suspendConnectivityDiagnostics,
} from "@/lib/connectivity-diagnostics"

const OPEN_DOC_GESTURE_MS = 5_000

const FOCUS_CHANGE_HEARTBEAT_THROTTLE_MS = 10_000

export type SocketStatus = "disconnected" | "connecting" | "connected" | "reconnecting"

interface SocketContextValue {
  socket: Socket | null
  status: SocketStatus
  reconnectCount: number
  retryConnection: () => void
}

const SocketContext = createContext<SocketContextValue>({
  socket: null,
  status: "disconnected",
  reconnectCount: 0,
  retryConnection: () => {},
})

interface WorkspaceConfig {
  region: string
  wsUrl: string
}

interface SocketProviderProps {
  workspaceId: string
  children: ReactNode
}

export function SocketProvider({ workspaceId, children }: SocketProviderProps) {
  const [socket, setSocket] = useState<Socket | null>(null)
  const [status, setStatus] = useState<SocketStatus>("connecting")
  const [reconnectCount, setReconnectCount] = useState(0)
  const pageActivity = usePageActivity()
  const pageInteraction = usePageInteraction()
  const accountId = useAccountScopeOptional()?.activeWorkosUserId ?? null
  const shareDeviceWithAgentsRef = useRef(false)
  shareDeviceWithAgentsRef.current = useWorkspaceUserPreferences(workspaceId)?.shareDeviceWithAgents === true

  const retryConnectionRef = useRef<(() => void) | null>(null)
  const hasEverConnectedRef = useRef(false)

  useEffect(() => {
    runConnectivityDiagnosticsMaintenance()
    if (accountId) restoreConnectivityDiagnostics(accountId, workspaceId)
    else suspendConnectivityDiagnostics()

    let cancelled = false
    let activeSocket: Socket | null = null
    let activeWsUrl: string | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    function buildSocket(config: WorkspaceConfig): Socket {
      const wsUrl = import.meta.env.DEV ? config.wsUrl.replace("localhost", window.location.hostname) : config.wsUrl

      const connectionId = createDiagnosticId()
      let connectionGeneration = 0
      const s = io(wsUrl, {
        path: "/socket.io/",
        auth: { [ACCOUNT_ASSERTION_SOCKET_FIELD]: getAssertedAccount() },
        transports: ["websocket", "polling"],
        withCredentials: true,
        autoConnect: true,
      })

      setSocketDiagnosticContext(s, { connectionId, generation: connectionGeneration })

      const isStale = () => cancelled || activeSocket !== s

      s.on("connect", () => {
        if (isStale()) return
        const wasReconnecting = hasEverConnectedRef.current
        hasEverConnectedRef.current = true
        setStatus("connected")
        connectionGeneration++
        setSocketDiagnosticContext(s, { connectionId, generation: connectionGeneration })
        recordConnectivityEvent("socket_connect", { connectionId, generation: connectionGeneration })
        void flushConnectivityDiagnostics()

        if (wasReconnecting) {
          setReconnectCount((c) => c + 1)
          console.log("[Socket] Reconnected successfully")
        } else {
          console.log("[Socket] Connected to", config.region)
        }
      })

      s.on("disconnect", (reason) => {
        if (isStale()) return
        let diagnosticReason: "timeout" | "abort" | "server" | "transport" = "transport"
        if (reason === "ping timeout") diagnosticReason = "timeout"
        else if (reason === "io client disconnect") diagnosticReason = "abort"
        else if (reason === "io server disconnect") diagnosticReason = "server"
        recordConnectivityEvent("socket_disconnect", {
          connectionId,
          generation: connectionGeneration,
          reason: diagnosticReason,
        })
        setStatus(s.active ? "reconnecting" : "disconnected")
        if (hasEverConnectedRef.current) console.log("[Socket] Disconnected:", reason)
      })

      s.on("error", (error: { message: string }) => {
        if (isStale()) return
        recordConnectivityEvent("socket_error", { connectionId, generation: connectionGeneration, reason: "transport" })
        console.error("[Socket] Error:", error.message)
      })

      s.on("connect_error", (error: Error & { data?: { code?: string } }) => {
        if (isStale()) return
        recordConnectivityEvent("socket_error", { connectionId, generation: connectionGeneration, reason: "transport" })
        if (error.data?.code === AuthErrorCodes.ACCOUNT_MISMATCH) reportAccountMismatch()
        else setStatus(s.active ? "reconnecting" : "disconnected")
      })

      s.io.on("reconnect_attempt", (socketAttempt) => {
        if (isStale()) return
        setStatus("reconnecting")
        recordConnectivityEvent("socket_reconnect_start", {
          connectionId,
          generation: connectionGeneration,
          attempt: socketAttempt,
        })
        console.log(`[Socket] Reconnect attempt ${socketAttempt}`)
      })

      s.io.on("reconnect_error", (error) => {
        if (isStale()) return
        recordConnectivityEvent("socket_reconnect_error", {
          connectionId,
          generation: connectionGeneration,
          reason: "transport",
        })
        console.error("[Socket] Reconnect error:", error.message)
      })

      s.io.on("reconnect_failed", () => {
        if (isStale()) return
        recordConnectivityEvent("socket_reconnect_exhausted", {
          connectionId,
          generation: connectionGeneration,
          reason: "transport",
        })
        console.error("[Socket] Reconnect failed - giving up")
        setStatus("disconnected")
      })

      return s
    }

    function start(config: WorkspaceConfig) {
      const previous = activeSocket
      activeSocket = buildSocket(config)
      activeWsUrl = config.wsUrl
      previous?.close()
      setSocket(activeSocket)
    }

    async function fetchConfig(attempt = 0) {
      try {
        const config = await api.get<WorkspaceConfig>(`/api/workspaces/${workspaceId}/config`)
        if (cancelled) return
        setCachedWsConfig(workspaceId, config)

        if (!activeSocket || config.wsUrl !== activeWsUrl) {
          start(config)
        }
      } catch (error) {
        console.error("[Socket] Failed to fetch workspace config:", error)
        if (cancelled) return

        if (activeSocket) return

        if (attempt < 3) {
          const delay = 1000 * Math.pow(2, attempt)
          console.log(`[Socket] Retrying config fetch in ${delay}ms (attempt ${attempt + 1}/3)`)
          setStatus("reconnecting")
          retryTimer = setTimeout(() => {
            if (!cancelled) fetchConfig(attempt + 1)
          }, delay)
        } else {
          console.error("[Socket] Config fetch failed after 3 retries — giving up")
          setStatus("disconnected")
        }
      }
    }

    retryConnectionRef.current = () => {
      setStatus("reconnecting")
      if (activeSocket) activeSocket.connect()
      else void fetchConfig()
    }

    const cached = getCachedWsConfig(workspaceId)
    if (cached) {
      start(cached)
    }
    fetchConfig()

    return () => {
      cancelled = true
      retryConnectionRef.current = null
      hasEverConnectedRef.current = false
      if (retryTimer) clearTimeout(retryTimer)
      activeSocket?.close()
      setSocket(null)
      setStatus("connecting")
      setReconnectCount(0)
      suspendConnectivityDiagnostics()
    }
  }, [workspaceId, accountId])

  const focusChangeThrottleRef = useRef(0)
  const interactionThrottleRef = useRef(0)
  const lastSentInteractionAtRef = useRef(0)
  const previousPageActivityRef = useRef(pageActivity)
  const pageFocusedRef = useRef(pageActivity.isFocused)
  pageFocusedRef.current = pageActivity.isFocused

  useEffect(() => {
    if (!socket || status !== "connected") return
    setPreviewVisibilityEmitter((wsId, previewIds) => {
      socket.emit("previews:visible", { workspaceId: wsId, previewIds })
    })
    return () => setPreviewVisibilityEmitter(null)
  }, [socket, status])

  useEffect(() => {
    if (!socket || status !== "connected") return

    const emitHeartbeat = ({ docsChanged = false } = {}) => {
      const lastInteractionAt = pageInteraction.getLastInteractionAt()
      const freshInteraction = lastInteractionAt > lastSentInteractionAtRef.current
      lastSentInteractionAtRef.current = Math.max(lastSentInteractionAtRef.current, lastInteractionAt)
      const docsGesture = docsChanged && Date.now() - lastInteractionAt < OPEN_DOC_GESTURE_MS
      socket.emit(
        "heartbeat",
        buildHeartbeatPayload({
          focused: pageFocusedRef.current,
          interacted: freshInteraction || docsGesture,
          shareDeviceWithAgents: shareDeviceWithAgentsRef.current,
          openDocIds: getOpenDocIds(),
        })
      )
    }

    emitHeartbeat()
    const heartbeatInterval = setInterval(() => emitHeartbeat(), PERIODIC_HEARTBEAT_INTERVAL_MS)

    const unsubscribe = pageInteraction.subscribe(() => {
      const now = Date.now()
      if (now - interactionThrottleRef.current < HEARTBEAT_INTERACTION_THROTTLE_MS) return
      interactionThrottleRef.current = now
      emitHeartbeat()
    })

    const unsubscribeOpenDocs = subscribeOpenDocs(() => emitHeartbeat({ docsChanged: true }))

    return () => {
      clearInterval(heartbeatInterval)
      unsubscribe()
      unsubscribeOpenDocs()
    }
  }, [socket, status, pageInteraction])

  useSwPresence(pageInteraction)

  useEffect(() => {
    const previousPageActivity = previousPageActivityRef.current
    const gainedFocus = !previousPageActivity.isFocused && pageActivity.isFocused
    const becameVisible = !previousPageActivity.isVisible && pageActivity.isVisible

    if (!socket || status !== "connected") {
      previousPageActivityRef.current = pageActivity
      return
    }

    previousPageActivityRef.current = pageActivity

    if (!gainedFocus && !becameVisible) return

    const now = Date.now()
    if (gainedFocus || now - focusChangeThrottleRef.current > FOCUS_CHANGE_HEARTBEAT_THROTTLE_MS) {
      focusChangeThrottleRef.current = now
      socket.emit(
        "heartbeat",
        buildHeartbeatPayload({
          focused: pageActivity.isFocused,
          interacted: false,
          shareDeviceWithAgents: shareDeviceWithAgentsRef.current,
          openDocIds: getOpenDocIds(),
        })
      )
    }
  }, [socket, status, pageActivity])

  const value = useMemo(
    () => ({
      socket,
      status,
      reconnectCount,
      retryConnection: () => retryConnectionRef.current?.(),
    }),
    [socket, status, reconnectCount]
  )
  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
}

export function useSocket(): Socket | null {
  return useContext(SocketContext).socket
}

export function useSocketStatus(): SocketStatus {
  return useContext(SocketContext).status
}

export function useSocketConnected(): boolean {
  return useContext(SocketContext).status === "connected"
}

export function useSocketReconnectCount(): number {
  return useContext(SocketContext).reconnectCount
}

export function useRetrySocketConnection(): () => void {
  return useContext(SocketContext).retryConnection
}
