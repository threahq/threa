import { useSyncExternalStore } from "react"
import type { CallMode } from "@/calls/config"

export interface IncomingCall {
  attemptId: string
  callId: string
  workspaceId: string
  streamId: string
  inviterId: string
  inviterName: string | null
  mode: CallMode
  expiresAtMs: number
}

let calls: IncomingCall[] = []
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function clearTimer(attemptId: string): void {
  const timer = timers.get(attemptId)
  if (timer) {
    clearTimeout(timer)
    timers.delete(attemptId)
  }
}

export function addIncomingCall(call: IncomingCall): void {
  if (call.expiresAtMs <= Date.now()) return
  if (calls.some((c) => c.attemptId === call.attemptId)) return
  calls = [...calls, call]
  clearTimer(call.attemptId)
  timers.set(
    call.attemptId,
    setTimeout(() => settleIncomingCall(call.attemptId), Math.max(0, call.expiresAtMs - Date.now()))
  )
  emit()
}

export function settleIncomingCall(attemptId: string): void {
  clearTimer(attemptId)
  if (!calls.some((c) => c.attemptId === attemptId)) return
  calls = calls.filter((c) => c.attemptId !== attemptId)
  emit()
}

export function resetIncomingCallStoreCache(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  if (calls.length === 0) return
  calls = []
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): IncomingCall[] {
  return calls
}

export function useIncomingCalls(): IncomingCall[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function getIncomingCalls(): IncomingCall[] {
  return calls
}
