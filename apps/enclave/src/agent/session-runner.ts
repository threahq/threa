import { logger as baseLogger } from "@threahq/agent-runtime/logger"
import type { WebSearchEngine } from "@threahq/agent-runtime/runtime"
import type { EnclaveSessionAssignment } from "@threahq/types"
import type { EnclaveKeyPair } from "../keystore"
import type { RawChatFn } from "../llm"
import type { BackendCallbacks } from "./backend-callbacks"
import { runEnclaveTurn } from "./run-turn"
import type { UsageAccumulator } from "./enclave-ai"

const logger = baseLogger.child({ name: "enclave-session" })

const HEARTBEAT_INTERVAL_MS = 5_000

export interface SessionRunnerDeps {
  keyPair: EnclaveKeyPair
  rawChat: RawChatFn
  callbacks: BackendCallbacks
  toolConfig?: { webSearchEngines: WebSearchEngine[] }
}

export async function runEnclaveSession(deps: SessionRunnerDeps, assignment: EnclaveSessionAssignment): Promise<void> {
  const { sessionId } = assignment

  const abortController = new AbortController()

  const heartbeat = setInterval(() => {
    void deps.callbacks
      .heartbeat(sessionId)
      .then(({ abort }) => {
        if (abort && !abortController.signal.aborted) {
          logger.info({ sessionId }, "Session abort requested via heartbeat")
          abortController.abort()
        }
      })
      .catch((err) => {
        logger.warn({ err, sessionId }, "Session heartbeat failed")
      })
  }, HEARTBEAT_INTERVAL_MS)

  const usage: UsageAccumulator = { promptTokens: 0, completionTokens: 0, cost: 0 }

  try {
    const result = await runEnclaveTurn(
      {
        keyPair: deps.keyPair,
        rawChat: deps.rawChat,
        onMessage: (reply) => deps.callbacks.message(sessionId, reply),
        onStepStarted: (step) => deps.callbacks.stepStarted(sessionId, step),
        onStep: (step) => deps.callbacks.step(sessionId, step),
        onSubstep: (substep) => deps.callbacks.substep(sessionId, substep),
        onNamingDecision: (decision) => deps.callbacks.namingDecision(sessionId, decision),
        onSealedSummary: (sealed) => deps.callbacks.sealedSummary(sessionId, sealed),
        pollNewMessages: (afterSequence) => deps.callbacks.pollMessages(sessionId, afterSequence),
        tools: deps.toolConfig ? { webSearchEngines: deps.toolConfig.webSearchEngines } : undefined,
        abortSignal: abortController.signal,
        usage,
      },
      assignment
    )
    await deps.callbacks.complete(sessionId, result)
    logger.info({ sessionId, messages: result.messageIds.length }, "Enclave session completed")
  } catch (err) {
    const errorName = err instanceof Error ? err.name : typeof err
    logger.error({ errorName, sessionId }, "Enclave session failed")
    clearInterval(heartbeat)
    await deps.callbacks
      .fail(sessionId, { errorName, model: assignment.model, usage: { ...usage } })
      .catch((failErr) => {
        const failErrorName = failErr instanceof Error ? failErr.name : typeof failErr
        logger.warn({ errorName: failErrorName, sessionId }, "Enclave session fail callback failed")
      })
  } finally {
    clearInterval(heartbeat)
  }
}
