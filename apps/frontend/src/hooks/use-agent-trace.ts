import { useCallback, useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useSocket, useSocketReconnectCount } from "@/contexts"
import { agentSessionsApi } from "@/api"
import { debugBootstrap } from "@/lib/bootstrap-debug"
import { joinRoomWithAck } from "@/lib/socket-room"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { decryptAgentSubstepText } from "@/lib/crypto/agent-substep"
import type {
  AgentSessionStep,
  AgentSession,
  AgentSessionStatus,
  AgentSessionWithSteps,
  AgentSessionSubstepPayload,
  StepStartedPayload,
  StepProgressPayload,
  StepCompletedPayload,
  StepVerificationPayload,
  SessionTerminalPayload,
  AgentStepType,
} from "@threahq/types"

export interface StreamingSubstep {
  text: string
  at: string
}

interface UseAgentTraceResult {
  steps: AgentSessionStep[]
  streamingContent: Record<string, string>
  streamingSubsteps: Partial<Record<AgentStepType, StreamingSubstep[]>>
  session: AgentSession | null
  relatedSessions: AgentSession[]
  persona: AgentSessionWithSteps["persona"] | null
  status: AgentSessionStatus | null
  isLoading: boolean
  error: Error | null
}

export function useAgentTrace(workspaceId: string, sessionId: string): UseAgentTraceResult {
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  const userId = useWorkspaceUserId(workspaceId)

  const [realtimeSteps, setRealtimeSteps] = useState<Map<string, AgentSessionStep>>(new Map())
  const [streamingContent, setStreamingContent] = useState<Record<string, string>>({})
  const [streamingSubsteps, setStreamingSubsteps] = useState<Partial<Record<AgentStepType, StreamingSubstep[]>>>({})
  const [terminalStatus, setTerminalStatus] = useState<"completed" | "failed" | null>(null)
  const closedAtByTypeRef = useRef<Map<AgentStepType, string>>(new Map())
  const terminalSessionKeyRef = useRef<string | null>(null)
  const [isSubscribed, setIsSubscribed] = useState(false)
  const [isSubscribing, setIsSubscribing] = useState(false)
  const [subscriptionError, setSubscriptionError] = useState<Error | null>(null)

  const {
    data,
    isLoading: isQueryLoading,
    error: queryError,
  } = useQuery({
    queryKey: ["agent-session", workspaceId, sessionId],
    queryFn: () => agentSessionsApi.getSession(workspaceId, sessionId),
    enabled: !!workspaceId && !!sessionId && isSubscribed,
    staleTime: 0,
  })

  debugBootstrap("Agent trace observer state", {
    workspaceId,
    sessionId,
    hasSocket: !!socket,
    isSubscribed,
    isSubscribing,
    queryLoading: isQueryLoading,
    hasQueryError: !!queryError,
  })

  const handleStepStarted = useCallback(
    (payload: StepStartedPayload) => {
      if (payload?.sessionId !== sessionId || !payload.step?.id) return
      setRealtimeSteps((prev) => {
        if (prev.get(payload.step.id)?.completedAt) return prev
        const next = new Map(prev)
        next.set(payload.step.id, payload.step)
        return next
      })
    },
    [sessionId]
  )

  const handleStepProgress = useCallback(
    (payload: StepProgressPayload) => {
      if (payload?.sessionId !== sessionId || !payload.stepId) return
      if (payload.content != null) {
        setStreamingContent((prev) => ({ ...prev, [payload.stepId]: payload.content! }))
      }
    },
    [sessionId]
  )

  const handleStepCompleted = useCallback(
    (payload: StepCompletedPayload) => {
      if (payload?.sessionId !== sessionId || !payload.step?.id) return
      setRealtimeSteps((prev) => {
        const next = new Map(prev)
        next.set(payload.step.id, payload.step)
        return next
      })
      setStreamingContent((prev) => {
        const { [payload.step.id]: _, ...rest } = prev
        return rest
      })
      const completedType = payload.step.stepType
      if (completedType) {
        closedAtByTypeRef.current.set(completedType, payload.step.completedAt ?? new Date().toISOString())
        setStreamingSubsteps((prev) => {
          if (!(completedType in prev)) return prev
          const next = { ...prev }
          delete next[completedType]
          return next
        })
      }
    },
    [sessionId]
  )

  const handleStepVerification = useCallback(
    (payload: StepVerificationPayload) => {
      if (payload?.sessionId !== sessionId || !payload.stepId) return
      setRealtimeSteps((prev) => {
        const existing = prev.get(payload.stepId)
        if (!existing) return prev
        const next = new Map(prev)
        next.set(payload.stepId, { ...existing, verification: payload.verification })
        return next
      })
    },
    [sessionId]
  )

  const appendSubstep = useCallback((stepType: AgentStepType, text: string, at: string) => {
    const closedAt = closedAtByTypeRef.current.get(stepType)
    if (closedAt && at <= closedAt) return
    setStreamingSubsteps((prev) => {
      const list = prev[stepType] ?? []
      if (list.some((s) => s.text === text && s.at === at)) return prev
      const merged = [...list, { text, at }].sort((a, b) => a.at.localeCompare(b.at))
      const deduped = merged.filter((s, i) => i === 0 || s.text !== merged[i - 1]?.text)
      return { ...prev, [stepType]: deduped }
    })
  }, [])

  const handleSubstep = useCallback(
    (payload: AgentSessionSubstepPayload) => {
      if (payload?.sessionId !== sessionId || !payload.stepType) return
      if (typeof payload.substep === "string" && payload.substep) {
        appendSubstep(payload.stepType, payload.substep, payload.updatedAt)
        return
      }
      if (typeof payload.ciphertext === "string" && payload.envelope) {
        const { ciphertext, envelope, streamId: substepStreamId, stepType, updatedAt } = payload
        void decryptAgentSubstepText(
          { streamId: substepStreamId, ciphertext, envelope },
          { workspaceId, userId: userId ?? "" }
        ).then((text) => {
          if (text) appendSubstep(stepType, text, updatedAt)
        })
      }
    },
    [sessionId, workspaceId, userId, appendSubstep]
  )

  const handleCompleted = useCallback(
    (payload: SessionTerminalPayload) => {
      if (payload.event.payload.sessionId !== sessionId) return
      setTerminalStatus("completed")
    },
    [sessionId]
  )

  const handleFailed = useCallback(
    (payload: SessionTerminalPayload) => {
      if (payload.event.payload.sessionId !== sessionId) return
      setTerminalStatus("failed")
    },
    [sessionId]
  )

  useEffect(() => {
    if (!socket || !workspaceId || !sessionId) return

    const room = `ws:${workspaceId}:agent_session:${sessionId}`
    const sessionKey = `${workspaceId}:${sessionId}`
    const abortController = new AbortController()

    setRealtimeSteps(new Map())
    setStreamingContent({})
    setStreamingSubsteps({})
    closedAtByTypeRef.current = new Map()
    if (terminalSessionKeyRef.current !== sessionKey) {
      terminalSessionKeyRef.current = sessionKey
      setTerminalStatus(null)
    }
    setIsSubscribed(false)
    setIsSubscribing(true)
    setSubscriptionError(null)

    socket.on("agent_session:step:started", handleStepStarted)
    socket.on("agent_session:step:progress", handleStepProgress)
    socket.on("agent_session:step:completed", handleStepCompleted)
    socket.on("agent_session:step:verification", handleStepVerification)
    socket.on("agent_session:substep", handleSubstep)
    socket.on("agent_session:completed", handleCompleted)
    socket.on("agent_session:failed", handleFailed)

    debugBootstrap("Agent trace joining session room", { workspaceId, sessionId, room })
    void joinRoomWithAck(socket, room, { signal: abortController.signal })
      .then(() => {
        setIsSubscribed(true)
      })
      .catch((error: unknown) => {
        if (abortController.signal.aborted) return
        const joinError = error instanceof Error ? error : new Error("Failed to subscribe to session room")
        console.error(
          `[AgentTrace] Failed to receive join ack for ${room}; continuing with bootstrap fetch and realtime listeners`,
          joinError
        )
        setSubscriptionError(joinError)
        setIsSubscribed(true)
      })
      .finally(() => {
        if (abortController.signal.aborted) return
        setIsSubscribing(false)
      })

    return () => {
      abortController.abort()
      setIsSubscribed(false)
      socket.emit("leave", room)
      socket.off("agent_session:step:started", handleStepStarted)
      socket.off("agent_session:step:progress", handleStepProgress)
      socket.off("agent_session:step:completed", handleStepCompleted)
      socket.off("agent_session:step:verification", handleStepVerification)
      socket.off("agent_session:substep", handleSubstep)
      socket.off("agent_session:completed", handleCompleted)
      socket.off("agent_session:failed", handleFailed)
    }
  }, [
    socket,
    reconnectCount,
    workspaceId,
    sessionId,
    handleStepStarted,
    handleStepProgress,
    handleStepCompleted,
    handleStepVerification,
    handleSubstep,
    handleCompleted,
    handleFailed,
  ])

  const mergedSteps = mergeSteps(data?.steps ?? [], realtimeSteps)

  const status: AgentSessionStatus | null = terminalStatus ?? data?.session.status ?? null

  return {
    steps: mergedSteps,
    streamingContent,
    streamingSubsteps,
    session: data?.session ?? null,
    relatedSessions: data?.relatedSessions ?? [],
    persona: data?.persona ?? null,
    status,
    isLoading: (isSubscribing && !data) || isQueryLoading,
    error: (queryError as Error | null) ?? (data ? null : subscriptionError),
  }
}

function mergeSteps(apiSteps: AgentSessionStep[], realtimeSteps: Map<string, AgentSessionStep>): AgentSessionStep[] {
  const merged = new Map<string, AgentSessionStep>()

  for (const step of apiSteps) {
    merged.set(step.id, step)
  }

  for (const [id, step] of realtimeSteps) {
    if (!step.completedAt && merged.get(id)?.completedAt) continue
    merged.set(id, step)
  }

  return Array.from(merged.values()).sort((a, b) => a.stepNumber - b.stepNumber)
}
