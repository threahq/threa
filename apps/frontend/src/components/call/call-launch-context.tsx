import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { ApiError } from "@/api/client"
import type { CallMode } from "@/calls/config"
import { CallCaptureError, CallStartCancelledError } from "@/calls/call-manager"
import { getCallState } from "@/stores/call-store"
import { useCallManager } from "./call-manager-context"
import { useCallPhase } from "./call-store-hooks"
import { classifyMediaError, type MediaPermissionError } from "@/calls/media-permissions"

export interface CallLaunchRequest {
  workspaceId: string
  streamId: string
  mode: CallMode
  expectedCallId?: string
  cameraOn?: boolean
  takeover?: boolean
}

export type CallLaunchState =
  | { status: "idle" }
  | { status: "requesting"; request: CallLaunchRequest }
  | { status: "permission_error"; request: CallLaunchRequest; error: MediaPermissionError }
  | { status: "join_error"; request: CallLaunchRequest; message: string }
  | { status: "takeover_prompt"; request: CallLaunchRequest }

interface CallLaunchContextValue {
  state: CallLaunchState
  callActive: boolean
  launch: (request: CallLaunchRequest) => void
  retry: () => void
  takeOver: () => void
  cancel: () => void
}

const CallLaunchContext = createContext<CallLaunchContextValue | null>(null)

export function CallLaunchProvider({ children }: { children: ReactNode }) {
  const manager = useCallManager()
  const phase = useCallPhase()
  const [state, setState] = useState<CallLaunchState>({ status: "idle" })
  const runIdRef = useRef(0)
  const inFlightRef = useRef(false)

  const run = useCallback(
    async (request: CallLaunchRequest) => {
      if (inFlightRef.current || getCallState().phase !== "idle") return
      const runId = ++runIdRef.current
      inFlightRef.current = true
      setState({ status: "requesting", request })
      try {
        await manager.startCall(request)
        if (runId !== runIdRef.current) return
        setState({ status: "idle" })
      } catch (err) {
        if (runId !== runIdRef.current) return
        if (err instanceof CallStartCancelledError) {
          setState({ status: "idle" })
          return
        }
        if (err instanceof CallCaptureError) {
          const error = classifyMediaError((err as { cause?: unknown }).cause ?? err)
          setState({ status: "permission_error", request, error })
          return
        }
        if (ApiError.isApiError(err) && err.code === "CALL_ENDPOINT_ACTIVE") {
          setState({ status: "takeover_prompt", request })
          return
        }
        if (ApiError.isApiError(err) && err.code === "CALL_ENDED") {
          setState({ status: "idle" })
          toast.info("This call has ended")
          return
        }
        const message = err instanceof Error ? err.message : String(err)
        setState({ status: "join_error", request, message })
        toast.error("Couldn't start the call")
      } finally {
        inFlightRef.current = false
      }
    },
    [manager]
  )

  const launch = useCallback((request: CallLaunchRequest) => void run(request), [run])

  const retry = useCallback(() => {
    if (state.status === "permission_error" || state.status === "join_error") void run(state.request)
  }, [run, state])

  const takeOver = useCallback(() => {
    if (state.status === "takeover_prompt") void run({ ...state.request, takeover: true })
  }, [run, state])

  const cancel = useCallback(() => {
    runIdRef.current++
    setState({ status: "idle" })
    void manager.leaveCall()
  }, [manager])

  useEffect(() => {
    if (
      phase !== "idle" &&
      (state.status === "join_error" || state.status === "permission_error" || state.status === "takeover_prompt")
    ) {
      setState({ status: "idle" })
    }
  }, [phase, state.status])

  const callActive = phase !== "idle" || state.status === "requesting"

  const value = useMemo<CallLaunchContextValue>(
    () => ({ state, callActive, launch, retry, takeOver, cancel }),
    [state, callActive, launch, retry, takeOver, cancel]
  )

  return <CallLaunchContext.Provider value={value}>{children}</CallLaunchContext.Provider>
}

export function useCallLaunch(): CallLaunchContextValue {
  const ctx = useContext(CallLaunchContext)
  if (!ctx) throw new Error("useCallLaunch must be used within a CallLaunchProvider")
  return ctx
}
