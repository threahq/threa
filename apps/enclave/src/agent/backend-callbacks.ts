import {
  ENCLAVE_CALLBACK_TOKEN_HEADER,
  INTERNAL_API_KEY_HEADER,
  type EnclaveMidTurnMessage,
  type EnclaveNamingDecision,
  type EnclaveMidTurnMessagesResponse,
  type EnclaveSessionHeartbeatResponse,
  type SealedReply,
  type EnclaveSealedSummary,
  type SealedStep,
  type SealedStepStart,
  type EnclaveSealedSubstep,
  type EnclaveSessionResult,
  type EnclaveSessionFailure,
} from "@threahq/types"
import type { EnclaveConfig } from "../config"

export interface BackendCallbacks {
  heartbeat(sessionId: string): Promise<EnclaveSessionHeartbeatResponse>
  message(sessionId: string, reply: SealedReply): Promise<void>
  pollMessages(sessionId: string, afterSequence: bigint): Promise<EnclaveMidTurnMessage[]>
  stepStarted(sessionId: string, step: SealedStepStart): Promise<void>
  step(sessionId: string, step: SealedStep): Promise<void>
  substep(sessionId: string, substep: EnclaveSealedSubstep): Promise<void>
  complete(sessionId: string, result: EnclaveSessionResult): Promise<void>
  fail(sessionId: string, failure: EnclaveSessionFailure): Promise<void>
  namingDecision(sessionId: string, decision: EnclaveNamingDecision): Promise<void>
  sealedSummary(sessionId: string, sealed: EnclaveSealedSummary): Promise<void>
}

const HEARTBEAT_TIMEOUT_MS = 10_000
const MESSAGE_TIMEOUT_MS = 30_000
const STEP_TIMEOUT_MS = 30_000
const COMPLETE_TIMEOUT_MS = 30_000

export function createBackendCallbacks(config: EnclaveConfig, callbackToken?: string): BackendCallbacks {
  const base = config.backendBaseUrl
  const headers = {
    "Content-Type": "application/json",
    [INTERNAL_API_KEY_HEADER]: config.internalApiKey,
    ...(callbackToken ? { [ENCLAVE_CALLBACK_TOKEN_HEADER]: callbackToken } : {}),
  }

  return {
    async heartbeat(sessionId) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/heartbeat`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session heartbeat failed: ${res.status}`)
      const body = (await res.json()) as EnclaveSessionHeartbeatResponse
      if (typeof body?.abort !== "boolean") throw new Error("session heartbeat returned an invalid body")
      return { abort: body.abort }
    },

    async message(sessionId, reply) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(reply),
        signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session message failed: ${res.status}`)
    },

    async pollMessages(sessionId, afterSequence) {
      const url = `${base}/internal/enclave-runtimes/sessions/${sessionId}/messages?after=${afterSequence.toString()}`
      const res = await fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session poll-messages failed: ${res.status}`)
      const body = (await res.json()) as EnclaveMidTurnMessagesResponse
      if (!Array.isArray(body?.messages)) throw new Error("session poll-messages returned an invalid body")
      return body.messages
    },

    async stepStarted(sessionId, step) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/steps/started`, {
        method: "POST",
        headers,
        body: JSON.stringify(step),
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session step:started failed: ${res.status}`)
    },

    async step(sessionId, step) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/steps`, {
        method: "POST",
        headers,
        body: JSON.stringify(step),
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session step failed: ${res.status}`)
    },

    async substep(sessionId, substep) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/substeps`, {
        method: "POST",
        headers,
        body: JSON.stringify(substep),
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session substep failed: ${res.status}`)
    },

    async complete(sessionId, result) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify(result),
        signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session complete failed: ${res.status}`)
    },

    async fail(sessionId, failure) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/fail`, {
        method: "POST",
        headers,
        body: JSON.stringify(failure),
        signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session fail failed: ${res.status}`)
    },

    async namingDecision(sessionId, decision) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/naming-decision`, {
        method: "POST",
        headers,
        body: JSON.stringify(decision),
        signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session naming-decision failed: ${res.status}`)
    },

    async sealedSummary(sessionId, sealed) {
      const res = await fetch(`${base}/internal/enclave-runtimes/sessions/${sessionId}/sealed-summary`, {
        method: "POST",
        headers,
        body: JSON.stringify(sealed),
        signal: AbortSignal.timeout(MESSAGE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`session sealed-summary failed: ${res.status}`)
    },
  }
}
