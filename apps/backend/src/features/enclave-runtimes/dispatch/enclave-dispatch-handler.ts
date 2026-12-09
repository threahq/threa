import type { Pool } from "pg"
import { AuthorTypes, CompanionModes, StreamTypes } from "@threahq/types"
import { CursorLock, DebounceWithMaxWait, ensureListenerFromLatest, type ProcessResult } from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { OutboxRepository, type OutboxHandler } from "../../../lib/outbox"
import { resolveDeliveryVerdict, TrustTiers } from "@threahq/agent-runtime"
import { resolveSealingContext } from "../../e2e-streams"
import { StreamRepository } from "../../streams"
import { logger } from "../../../lib/logger"
import { enqueueEnclaveInvocation } from "../claim-service"

const DEFAULT_CONFIG = {
  batchSize: 100,
  debounceMs: 50,
  maxWaitMs: 200,
  lockDurationMs: 10_000,
  refreshIntervalMs: 5_000,
  maxRetries: 5,
  baseBackoffMs: 1_000,
}

export class EnclaveDispatchHandler implements OutboxHandler {
  readonly listenerId = "enclave_dispatch"

  private readonly db: Pool
  private readonly cursorLock: CursorLock
  private readonly debouncer: DebounceWithMaxWait
  private readonly batchSize: number

  constructor(db: Pool) {
    this.db = db
    this.batchSize = DEFAULT_CONFIG.batchSize
    this.cursorLock = new CursorLock({
      pool: db,
      listenerId: this.listenerId,
      lockDurationMs: DEFAULT_CONFIG.lockDurationMs,
      refreshIntervalMs: DEFAULT_CONFIG.refreshIntervalMs,
      maxRetries: DEFAULT_CONFIG.maxRetries,
      baseBackoffMs: DEFAULT_CONFIG.baseBackoffMs,
      batchSize: this.batchSize,
    })
    this.debouncer = new DebounceWithMaxWait(
      () => this.processEvents(),
      DEFAULT_CONFIG.debounceMs,
      DEFAULT_CONFIG.maxWaitMs,
      (err) => logger.error({ err, listenerId: this.listenerId }, "EnclaveDispatchHandler debouncer error")
    )
  }

  async ensureListener(): Promise<void> {
    await ensureListenerFromLatest(this.db, this.listenerId)
  }

  handle(): void {
    this.debouncer.trigger()
  }

  private async processEvents(): Promise<void> {
    await this.cursorLock.run(async (cursor, processedIds): Promise<ProcessResult> => {
      const events = await OutboxRepository.fetchAfterId(this.db, cursor, this.batchSize, processedIds)
      if (events.length === 0) return { status: "no_events" }

      const seen: bigint[] = []
      try {
        for (const event of events) {
          if (event.eventType !== "message:created") {
            seen.push(event.id)
            continue
          }
          const payload = parseMessagePayload(event.payload)
          if (!payload) {
            seen.push(event.id)
            continue
          }
          const { streamId, workspaceId, event: messageEvent } = payload

          if (messageEvent.actorType !== AuthorTypes.USER || !messageEvent.actorId) {
            seen.push(event.id)
            continue
          }
          const sealing = await resolveSealingContext(this.db, {
            workspaceId,
            streamId,
            actor: { kind: "enclave" },
          })
          const verdict = resolveDeliveryVerdict({ trust: TrustTiers.FIRST_PARTY_ATTESTED, sealing })
          if (verdict.delivery !== "sealed") {
            seen.push(event.id)
            continue
          }

          const stream = await StreamRepository.findById(this.db, workspaceId, streamId)
          if (!stream) {
            seen.push(event.id)
            continue
          }
          let companionSource = stream
          if (stream.companionMode !== CompanionModes.ON && stream.rootStreamId) {
            const rootStream = await StreamRepository.findById(this.db, workspaceId, stream.rootStreamId)
            if (
              rootStream &&
              rootStream.type === StreamTypes.SCRATCHPAD &&
              rootStream.companionMode === CompanionModes.ON
            ) {
              companionSource = rootStream
            }
          }
          if (companionSource.companionMode !== CompanionModes.ON) {
            seen.push(event.id)
            continue
          }

          await enqueueEnclaveInvocation(this.db, {
            workspaceId,
            streamId,
            rootStreamId: stream.rootStreamId ?? streamId,
            messageId: messageEvent.payload.messageId,
            triggeredBy: messageEvent.actorId,
          })
          logger.info(
            { workspaceId, streamId, messageId: messageEvent.payload.messageId },
            "Enclave invocation enqueued"
          )
          seen.push(event.id)
        }
        return { status: "processed", processedIds: seen }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        return seen.length > 0 ? { status: "error", error, processedIds: seen } : { status: "error", error }
      }
    })
  }
}
