import type { Pool, PoolClient } from "pg"
import { randomUUID } from "node:crypto"
import {
  AuthorTypes,
  ENCLAVE_ASSIGNMENT_MAX_DELETED_MESSAGE_IDS,
  ENCLAVE_ASSIGNMENT_MAX_PRIOR_TRANSCRIPTS,
  ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
  StreamTypes,
  TitleSources,
  type EnclaveSessionAssignment,
  type EnclaveStreamEnvelope,
  AgentSessionFailureKinds,
  AgentSessionStatuses,
} from "@threahq/types"
import {
  AISpendDeniedError,
  TURN_DIGEST_INJECT_COUNT,
  parseModelId,
  type ModelRegistry,
  type SpendGate,
} from "@threahq/agent-runtime"
import { sessionId as newSessionId, eventId, enclaveInvocationId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { withTransaction, type Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { notifyEnclaveInvocationAvailable } from "./claim-nudge"
import { assertStreamWritable, StreamEventRepository, StreamPoliciesRepository, StreamRepository } from "../streams"
import { UserRepository } from "../workspaces"
import type { UserPreferencesService } from "../user-preferences"
import { E2eStreamActorsRepository, E2eStreamsRepository, StreamE2eKeyWrapsRepository } from "../e2e-streams"
import { MessageRepository, MessageWindows } from "../messaging"
import {
  DYNAMIC_NAMING_CLAIM_LEASE_SECONDS,
  DynamicNamingStateRepository,
  getNamingEligibility,
} from "../dynamic-naming"
import { AttachmentRepository } from "../attachments"
import {
  AgentSessionRepository,
  ConversationSummaryRepository,
  CONTEXT_WINDOW_CANDIDATE_CEILING,
  DEFAULT_CONTEXT_WINDOW_CHARS,
  ARIADNE_AGENT_ID,
  buildEnclaveSystemPrompt,
  PersonaRepository,
  failSessionWithLifecycleInTransaction,
  hashCallbackToken,
  isE2eCapablePersona,
  loadModelPlacement,
  resolveActorNames,
  resolveModelChain,
  type ModelPlacementDeps,
} from "../agents"
import { buildEnclaveSessionAssignment } from "./dispatch/request-builder"
import { ENCLAVE_RUNTIME_STALENESS_MS } from "./service"
import { RewrapNotificationsRepository, emitRewrapSocketNudge } from "../e2e-streams"
import {
  EnclaveInvocationsRepository,
  ENCLAVE_CLAIM_TTL_SECONDS,
  ENCLAVE_CLAIM_MAX_ATTEMPTS,
  ENCLAVE_PENDING_PARK_AFTER_MS,
  type EnclaveInvocation,
  type UnservablePendingInvocation,
} from "./invocations-repository"

const MAX_INLINE_ATTACHMENT_BYTES = 16 * 1024 * 1024
const MAX_INLINE_TOTAL_BASE64_CHARS = 32 * 1024 * 1024
export const MAX_INLINE_ATTACHMENT_COUNT = 64

const MAX_NO_OP_CLAIMS_PER_POLL = 20

export const ENCLAVE_NO_PLACEABLE_MODEL_ERROR =
  "Ariadne can't answer in this encrypted chat right now: none of the models it can use is available to this workspace."

export const STALE_RUNNING_HEARTBEAT_MS = 60_000

export const REWRAP_WEBPUSH_REEMIT_MS = 10 * 60 * 1000

export const REWRAP_WEBPUSH_GRACE_MS = 2 * 60 * 1000

export const ENCLAVE_RECONNECT_TIMEOUT_ERROR =
  "Ariadne couldn't reconnect to this encrypted chat in time. Open Threa while unlocked so Ariadne can pick it up, then ask again."

export const ENCLAVE_PENDING_TIMEOUT_ERROR = "Ariadne couldn't pick up this encrypted chat in time. Please ask again."

const ENCLAVE_PENDING_PARK_REASON = "No live enclave key could serve this stream in time"

type BuildOutcome = { kind: "assignment"; assignment: EnclaveSessionAssignment } | { kind: "no_op" } | { kind: "defer" }

export interface EnclaveClaimServiceDeps {
  pool: Pool
  storage: StorageProvider
  userPreferencesService: UserPreferencesService
  spendGate: SpendGate
  modelPlacement: EnclaveModelPlacementDeps
}

export type EnclaveModelPlacementDeps = Omit<ModelPlacementDeps, "routesFor" | "modelRegistry"> & {
  modelRegistry: ModelPlacementDeps["modelRegistry"] & Pick<ModelRegistry, "getRoutes">
}

const ENCLAVE_MODEL_PROVIDER = "openrouter"

export const ENCLAVE_AGENT_FUNCTION_ID = "enclave-agent-loop"

export class EnclaveClaimService {
  private readonly pool: Pool
  private readonly storage: StorageProvider
  private readonly userPreferencesService: UserPreferencesService
  private readonly spendGate: SpendGate
  private readonly modelPlacement: EnclaveModelPlacementDeps

  constructor(deps: EnclaveClaimServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
    this.userPreferencesService = deps.userPreferencesService
    this.spendGate = deps.spendGate
    this.modelPlacement = deps.modelPlacement
  }

  private async placeModels(
    workspaceId: string,
    persona: { model: string; escalationModel: string | null }
  ): Promise<{ model: string; fallbackModels: string[] } | null> {
    const { modelRegistry } = this.modelPlacement
    const placement = await loadModelPlacement(
      {
        ...this.modelPlacement,
        routesFor: (model) =>
          modelRegistry
            .getRoutes(model)
            .filter((route) => route.provider === ENCLAVE_MODEL_PROVIDER)
            .map((route) => route.route),
      },
      workspaceId
    )
    const [model, ...fallbackModels] = resolveModelChain(persona, {
      ...placement,
      purpose: { kind: "catch_up" },
      supersededSession: null,
    }).map((route) => parseModelId(route).modelId)
    return model ? { model, fallbackModels } : null
  }

  async claimTurn(keyId: string): Promise<EnclaveSessionAssignment | null> {
    const parked = await EnclaveInvocationsRepository.parkExhausted(this.pool, {
      maxAttempts: ENCLAVE_CLAIM_MAX_ATTEMPTS,
    })
    for (const row of parked) {
      logger.error(
        { invocationId: row.id, workspaceId: row.workspaceId, streamId: row.streamId, attempts: row.attempts },
        "Enclave invocation parked (dead-lettered)"
      )
    }
    await this.parkStalePending()

    await this.nudgeUnservableOwners()

    for (let i = 0; i < MAX_NO_OP_CLAIMS_PER_POLL; i++) {
      const claimToken = randomUUID()
      const accepted = await withTransaction(this.pool, async (tx) => {
        const candidate = await EnclaveInvocationsRepository.findNextClaimable(tx, {
          keyId,
          maxAttempts: ENCLAVE_CLAIM_MAX_ATTEMPTS,
        })
        if (!candidate) return { kind: "none" as const }

        const trigger = await MessageRepository.findById(tx, candidate.workspaceId, candidate.messageId)
        if (!trigger || trigger.authorType !== AuthorTypes.USER) {
          const claimed = await EnclaveInvocationsRepository.claimNext(tx, candidate.workspaceId, {
            invocationId: candidate.id,
            keyId,
            claimToken,
            claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
            maxAttempts: ENCLAVE_CLAIM_MAX_ATTEMPTS,
          })
          if (claimed) {
            await EnclaveInvocationsRepository.failClaimed(tx, {
              workspaceId: candidate.workspaceId,
              id: claimed.id,
              keyId,
              claimToken,
              errorMessage: "STREAM_READ_ONLY:missing_initiating_user",
            })
          }
          return { kind: "no_op" as const }
        }

        let denialReason: string | null = null
        try {
          await assertStreamWritable(tx, {
            workspaceId: candidate.workspaceId,
            streamId: candidate.streamId,
            principal: { kind: "user", userId: trigger.authorId },
          })
        } catch (error) {
          const denial = error as { code?: string; details?: { reason?: string } }
          if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
          denialReason =
            denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : (denial.details?.reason ?? "not_a_member")
        }

        const invocation = await EnclaveInvocationsRepository.claimNext(tx, candidate.workspaceId, {
          invocationId: candidate.id,
          keyId,
          claimToken,
          claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
          maxAttempts: ENCLAVE_CLAIM_MAX_ATTEMPTS,
        })
        if (!invocation) return { kind: "none" as const }
        if (denialReason) {
          await EnclaveInvocationsRepository.failClaimed(tx, {
            workspaceId: candidate.workspaceId,
            id: invocation.id,
            keyId,
            claimToken,
            errorMessage: `STREAM_READ_ONLY:${denialReason}`,
          })
          return { kind: "no_op" as const }
        }
        return { kind: "claimed" as const, invocation }
      })
      if (accepted.kind === "none") return null
      if (accepted.kind === "no_op") continue

      const outcome = await this.buildTurn(accepted.invocation, keyId, claimToken)
      if (outcome.kind === "assignment") return outcome.assignment
      if (outcome.kind === "defer") return null
    }
    return null
  }

  async isRewrapOutstanding(params: {
    workspaceId: string
    rootStreamId: string
    ownerUserId: string
  }): Promise<boolean> {
    const rows = await EnclaveInvocationsRepository.findUnservablePending(this.pool, {
      stalenessMs: ENCLAVE_RUNTIME_STALENESS_MS,
      scope: params,
    })
    return rows.length > 0
  }

  private async nudgeUnservableOwners(): Promise<void> {
    try {
      const rows = await EnclaveInvocationsRepository.findUnservablePending(this.pool, {
        stalenessMs: ENCLAVE_RUNTIME_STALENESS_MS,
      })
      if (rows.length === 0) return

      const byStream = new Map<string, UnservablePendingInvocation>()
      for (const row of rows) {
        const key = `${row.workspaceId}:${row.rootStreamId}`
        const existing = byStream.get(key)
        if (!existing || row.createdAt < existing.createdAt) byStream.set(key, row)
      }

      const now = Date.now()
      for (const row of byStream.values()) {
        await this.emitRewrapNudge(row, now)
      }
    } catch (err) {
      logger.error({ err }, "Enclave re-wrap nudge sweep failed")
    }
  }

  private async parkStalePending(): Promise<void> {
    const stale = await EnclaveInvocationsRepository.findStalePending(this.pool, {
      pendingMaxAgeMs: ENCLAVE_PENDING_PARK_AFTER_MS,
    })
    if (stale.length === 0) return
    const rewrapWouldServe = new Set(
      (
        await EnclaveInvocationsRepository.findUnservablePending(this.pool, {
          stalenessMs: ENCLAVE_RUNTIME_STALENESS_MS,
        })
      ).map((row) => row.id)
    )
    for (const row of stale) {
      try {
        const parked = await withTransaction(this.pool, (tx) =>
          this.parkWithFailedTurn(tx, row, rewrapWouldServe.has(row.id))
        )
        if (parked) {
          logger.error(
            { invocationId: parked.id, workspaceId: parked.workspaceId, streamId: parked.streamId },
            "Enclave invocation parked: no live enclave key could serve this stream in time"
          )
        }
      } catch (err) {
        logger.error({ err, invocationId: row.id, workspaceId: row.workspaceId }, "Enclave park failed")
      }
    }
  }

  private async parkWithFailedTurn(
    tx: PoolClient,
    row: { id: string; workspaceId: string },
    rewrapWouldServe: boolean
  ): Promise<EnclaveInvocation | null> {
    const parked = await EnclaveInvocationsRepository.parkStalePending(tx, row.workspaceId, {
      id: row.id,
      pendingMaxAgeMs: ENCLAVE_PENDING_PARK_AFTER_MS,
      errorMessage: ENCLAVE_PENDING_PARK_REASON,
    })
    if (!parked) return null

    const { workspaceId, streamId, messageId: triggerMessageId } = parked
    const stream = await StreamRepository.findById(tx, workspaceId, streamId)
    const trigger = await MessageRepository.findById(tx, workspaceId, triggerMessageId)
    const persona = await PersonaRepository.findById(tx, workspaceId, ARIADNE_AGENT_ID)
    if (!stream || !trigger || !persona) {
      logger.warn(
        { invocationId: parked.id, streamFound: !!stream, triggerFound: !!trigger, personaFound: !!persona },
        "Enclave invocation parked without a failed turn"
      )
      return parked
    }

    const failedSessionId = newSessionId()
    const created = await AgentSessionRepository.insertRunningOrSkip(tx, {
      id: failedSessionId,
      workspaceId,
      streamId,
      personaId: ARIADNE_AGENT_ID,
      triggerMessageId,
      initialSequence: 0n,
    })
    if (!created) {
      logger.warn(
        { invocationId: parked.id, reason: "session_exists" },
        "Enclave invocation parked without a failed turn"
      )
      return parked
    }

    await this.insertStartedEvent(tx, {
      workspaceId,
      stream,
      sessionId: failedSessionId,
      personaName: persona.name,
      triggerMessageId,
      startedAt: created.createdAt,
    })
    await failSessionWithLifecycleInTransaction(
      tx,
      { id: failedSessionId, workspaceId, streamId, personaId: ARIADNE_AGENT_ID },
      stream,
      rewrapWouldServe ? ENCLAVE_RECONNECT_TIMEOUT_ERROR : ENCLAVE_PENDING_TIMEOUT_ERROR,
      undefined,
      rewrapWouldServe ? { failureKind: AgentSessionFailureKinds.ENCLAVE_RECONNECT_TIMEOUT } : undefined
    )
    return parked
  }

  private async emitRewrapNudge(row: UnservablePendingInvocation, now: number): Promise<void> {
    const { workspaceId, rootStreamId, ownerUserId } = row

    await withTransaction(this.pool, (tx) => emitRewrapSocketNudge(tx, { workspaceId, rootStreamId, ownerUserId }))

    if (now - row.createdAt.getTime() < REWRAP_WEBPUSH_GRACE_MS) return
    await withTransaction(this.pool, async (tx) => {
      const claimed = await RewrapNotificationsRepository.claimWebpushNudge(tx, {
        workspaceId,
        rootStreamId,
        reemitMs: REWRAP_WEBPUSH_REEMIT_MS,
      })
      if (!claimed) return
      await OutboxRepository.insert(tx, "e2e:rewrap_nudge", {
        workspaceId,
        targetUserId: ownerUserId,
        rootStreamId,
      })
    })
  }

  private async buildTurn(invocation: EnclaveInvocation, keyId: string, claimToken: string): Promise<BuildOutcome> {
    const { pool } = this
    const { workspaceId, streamId, messageId: triggerId, rootStreamId: e2eStreamId } = invocation
    const completeAsNoOp = async (reason: string): Promise<BuildOutcome> => {
      logger.info({ invocationId: invocation.id, workspaceId, streamId, reason }, "Enclave claim completed as no-op")
      await EnclaveInvocationsRepository.completeClaimed(pool, workspaceId, invocation.id)
      return { kind: "no_op" }
    }

    const triggerStream = await StreamRepository.findById(pool, workspaceId, streamId)
    if (!triggerStream) return completeAsNoOp("trigger stream gone")

    const e2e = await E2eStreamsRepository.getByStreamId(pool, workspaceId, e2eStreamId)
    if (!e2e) return completeAsNoOp("not an E2E stream")

    const actors = await E2eStreamActorsRepository.listForStream(pool, workspaceId, streamId)
    if (!actors.some((a) => a.kind === "enclave")) return completeAsNoOp("enclave actor not invited")

    const existing = await AgentSessionRepository.findByTriggerMessage(
      pool,
      workspaceId,
      triggerId,
      undefined,
      ARIADNE_AGENT_ID
    )
    if (existing?.status === AgentSessionStatuses.COMPLETED) {
      return completeAsNoOp("session already completed")
    }
    if (existing?.status === AgentSessionStatuses.RUNNING) {
      const heartbeatAgeMs = existing.heartbeatAt ? Date.now() - existing.heartbeatAt.getTime() : Infinity
      if (heartbeatAgeMs < STALE_RUNNING_HEARTBEAT_MS) {
        return completeAsNoOp("session already running")
      }
      logger.warn(
        { invocationId: invocation.id, sessionId: existing.id, heartbeatAgeMs },
        "Enclave claim deferred: trigger's RUNNING session looks runnerless; awaiting orphan cleanup"
      )
      return { kind: "defer" }
    }

    if (!isE2eCapablePersona(ARIADNE_AGENT_ID)) return completeAsNoOp("persona not e2e-capable")
    const persona = await PersonaRepository.findById(pool, workspaceId, ARIADNE_AGENT_ID)
    if (!persona || persona.status !== "active") return completeAsNoOp("persona not found or inactive")

    const trigger = await MessageRepository.findById(pool, workspaceId, triggerId)
    if (!trigger || !trigger.ciphertext) return completeAsNoOp("trigger message gone or not E2E")

    const ensureTriggerWritable = async (tx: PoolClient): Promise<boolean> => {
      const currentTrigger = await MessageRepository.findById(tx, workspaceId, triggerId)
      if (!currentTrigger || currentTrigger.authorType !== "user") {
        await EnclaveInvocationsRepository.failClaimed(tx, {
          workspaceId,
          id: invocation.id,
          keyId,
          claimToken,
          errorMessage: "STREAM_READ_ONLY:missing_initiating_user",
        })
        return false
      }
      try {
        await assertStreamWritable(tx, {
          workspaceId,
          streamId,
          principal: { kind: "user", userId: currentTrigger.authorId },
        })
      } catch (error) {
        const denial = error as { code?: string; details?: { reason?: string } }
        if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
        await EnclaveInvocationsRepository.failClaimed(tx, {
          workspaceId,
          id: invocation.id,
          keyId,
          claimToken,
          errorMessage: `STREAM_READ_ONLY:${
            denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : (denial.details?.reason ?? "not_a_member")
          }`,
        })
        return false
      }
      return true
    }

    const failTurnVisibly = (params: {
      error: string
      claimError: string
      options?: Parameters<typeof failSessionWithLifecycleInTransaction>[5]
    }) =>
      withTransaction(pool, async (tx) => {
        if (!(await ensureTriggerWritable(tx))) return "refused" as const
        const failedSessionId = newSessionId()
        const created = await AgentSessionRepository.insertRunningOrSkip(tx, {
          id: failedSessionId,
          workspaceId,
          streamId,
          personaId: ARIADNE_AGENT_ID,
          triggerMessageId: triggerId,
          serverId: keyId,
          initialSequence: 0n,
        })
        if (!created) return "busy" as const
        await EnclaveInvocationsRepository.attachSession(tx, {
          workspaceId,
          id: invocation.id,
          sessionId: failedSessionId,
        })
        await this.insertStartedEvent(tx, {
          workspaceId,
          stream: triggerStream,
          sessionId: failedSessionId,
          personaName: persona.name,
          triggerMessageId: triggerId,
          startedAt: created.createdAt,
        })
        await failSessionWithLifecycleInTransaction(
          tx,
          { id: failedSessionId, workspaceId, streamId, personaId: ARIADNE_AGENT_ID },
          triggerStream,
          params.error,
          (failTx) =>
            EnclaveInvocationsRepository.failClaimed(failTx, {
              workspaceId,
              id: invocation.id,
              keyId,
              claimToken,
              errorMessage: params.claimError,
            }),
          params.options
        )
        return "failed" as const
      })

    const models = await this.placeModels(workspaceId, persona)
    if (!models) {
      const outcome = await failTurnVisibly({
        error: ENCLAVE_NO_PLACEABLE_MODEL_ERROR,
        claimError: "NO_PLACEABLE_MODEL",
      })
      if (outcome === "busy") return completeAsNoOp("another session is running for this stream")
      if (outcome === "failed") {
        logger.warn(
          { invocationId: invocation.id, workspaceId, streamId, model: persona.model },
          "Enclave turn failed: no placeable model"
        )
      }
      return { kind: "no_op" }
    }

    const admission = { workspaceId, userId: trigger.authorId, functionId: ENCLAVE_AGENT_FUNCTION_ID }
    const decision = await this.spendGate.admit(admission)
    if (!decision.allowed) {
      const denial = new AISpendDeniedError(admission, decision.reason)
      const outcome = await failTurnVisibly({
        error: denial.message,
        claimError: `AI_SPEND_DENIED:${decision.reason}`,
        options: { spendDenial: decision.reason },
      })
      if (outcome === "busy") return completeAsNoOp("another session is running for this stream")
      if (outcome === "failed") {
        logger.warn(
          {
            invocationId: invocation.id,
            workspaceId,
            streamId,
            userId: trigger.authorId,
            functionId: ENCLAVE_AGENT_FUNCTION_ID,
            reason: decision.reason,
          },
          "Enclave turn denied by AI spend limit"
        )
      }
      return { kind: "no_op" }
    }

    const [wraps, window, preferences, authors, allowedToolCategories] = await Promise.all([
      StreamE2eKeyWrapsRepository.listForStream(pool, workspaceId, e2eStreamId),
      MessageWindows.around(pool, triggerStream, triggerId, CONTEXT_WINDOW_CANDIDATE_CEILING, 0),
      this.userPreferencesService.getPreferences(workspaceId, trigger.authorId),
      UserRepository.findByIds(pool, workspaceId, [trigger.authorId]),
      StreamPoliciesRepository.getToolPolicy(pool, workspaceId, triggerStream),
    ])
    const { opening: threadOpening, messages: surrounding } = window
    const authorNames = await resolveActorNames(pool, workspaceId, [
      trigger.authorId,
      ...surrounding.map((m) => m.authorId),
      ...(threadOpening ? [threadOpening.authorId] : []),
    ])

    const systemPrompt = await buildEnclaveSystemPrompt({
      pool,
      stream: triggerStream,
      invokingUserId: trigger.authorId,
      preferences,
      deviceTimezone: authors[0]?.timezone ?? undefined,
      persona,
      toolPolicy: allowedToolCategories,
    })

    const attachmentCiphertextIds = [
      triggerId,
      ...surrounding
        .filter((m) => m.id !== triggerId)
        .map((m) => m.id)
        .reverse(),
      ...(threadOpening ? [threadOpening.id] : []),
    ]
    const attachmentCiphertexts = await this.loadAttachmentCiphertexts(workspaceId, attachmentCiphertextIds)

    const [digestRows, summaryRow, transcriptRows] = await Promise.all([
      AgentSessionRepository.findRecentDigestStepsByStream(pool, workspaceId, {
        streamId,
        personaId: ARIADNE_AGENT_ID,
        limit: TURN_DIGEST_INJECT_COUNT,
      }),
      ConversationSummaryRepository.findByStreamAndPersona(pool, workspaceId, streamId, ARIADNE_AGENT_ID),
      AgentSessionRepository.findSealedTranscriptsForReplay(pool, workspaceId, {
        streamId,
        personaId: ARIADNE_AGENT_ID,
        budgetBytes: ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
        limit: ENCLAVE_ASSIGNMENT_MAX_PRIOR_TRANSCRIPTS,
      }),
    ])
    const recentDigests = digestRows
      .filter((row) => row.step.contentCiphertext && row.step.contentEnvelope)
      .reverse()
      .map((row) => ({
        ciphertext: row.step.contentCiphertext!,
        envelope: row.step.contentEnvelope as EnclaveStreamEnvelope,
        completedAt: (row.step.completedAt ?? row.sessionCreatedAt).toISOString(),
        stepId: row.step.id,
      }))

    const priorTranscripts = transcriptRows.reverse().map((row) => ({ ...row.sealed, sessionId: row.sessionId }))
    const oldestReplayed = transcriptRows[0]
    const deletedMessageIds = oldestReplayed
      ? (
          await StreamEventRepository.list(pool, workspaceId, streamId, {
            types: ["message_deleted"],
            afterSequence: oldestReplayed.triggerSequence ?? 0n,
            limit: ENCLAVE_ASSIGNMENT_MAX_DELETED_MESSAGE_IDS,
          })
        ).flatMap((event) => (event.payload as { messageId?: string }).messageId ?? [])
      : []

    const priorSummary = summaryRow?.sealed
      ? { ciphertext: summaryRow.sealed.ciphertext, envelope: summaryRow.sealed.envelope as EnclaveStreamEnvelope }
      : undefined
    const summaryCursor = priorSummary ? summaryRow!.lastSummarizedSequence.toString() : undefined

    const sid = newSessionId()
    const assignment = buildEnclaveSessionAssignment({
      callbackToken: claimToken,
      e2e,
      actors,
      eikKeyId: keyId,
      wraps,
      trigger,
      triggerStreamId: streamId,
      authorNames,
      ...(systemPrompt.temporal ? { temporal: systemPrompt.temporal } : {}),
      priorMessages: surrounding.filter((m) => m.id !== triggerId),
      threadOpening,
      persona: {
        systemPrompt: systemPrompt.stable,
        systemVolatilePrompt: systemPrompt.volatile,
        model: models.model,
        fallbackModels: models.fallbackModels,
        temperature: persona.temperature,
        maxTokens: persona.maxTokens,
      },
      replySenderId: ARIADNE_AGENT_ID,
      sessionId: sid,
      allowedToolCategories,
      attachmentCiphertexts,
      recentDigests,
      maxChars: DEFAULT_CONTEXT_WINDOW_CHARS,
      priorSummary,
      summaryCursor,
      priorTranscripts,
      deletedMessageIds,
    })
    if (!assignment) {
      throw new Error(
        `Claimed enclave invocation ${invocation.id} but key ${keyId} no longer covers stream ${e2eStreamId}'s generations`
      )
    }

    const session = await withTransaction(pool, async (tx) => {
      if (!(await ensureTriggerWritable(tx))) return null
      const created = await AgentSessionRepository.insertRunningOrSkip(tx, {
        id: sid,
        workspaceId,
        streamId,
        personaId: ARIADNE_AGENT_ID,
        triggerMessageId: triggerId,
        serverId: keyId,
        callbackTokenHash: hashCallbackToken(claimToken),
        replyKeyGeneration: assignment.reply.keyGeneration,
        initialSequence: trigger.sequence,
      })
      if (!created) return null

      if (triggerStream.type === StreamTypes.SCRATCHPAD && triggerStream.id === e2eStreamId) {
        const locked = await StreamRepository.findByIdForUpdateBlocking(tx, workspaceId, triggerStream.id)
        const source = locked?.displayNameSource ?? (locked?.displayName ? TitleSources.LEGACY : null)
        if (locked && !locked.archivedAt && (source === null || source === TitleSources.GENERATED)) {
          const stats = await MessageRepository.getNamingStats(tx, workspaceId, locked.id)
          const namingMessageCount = stats.count + 1
          const state = await DynamicNamingStateRepository.ensure(tx, {
            workspaceId,
            targetKind: "stream",
            targetId: locked.id,
            initialLastEvaluatedMessageCount: source === TitleSources.GENERATED ? 1 : 0,
          })
          const eligibility = getNamingEligibility(
            {
              lastEvaluatedMessageCount: state.lastEvaluatedMessageCount,
              consecutiveKeeps: state.consecutiveKeeps,
              completed: state.completedAt !== null,
              structureVersion: state.structureVersion,
              lastEvaluatedStructureVersion: state.lastEvaluatedStructureVersion,
            },
            namingMessageCount
          )
          if (
            eligibility.eligible &&
            (!state.claimToken || !state.claimExpiresAt || state.claimExpiresAt <= new Date())
          ) {
            const claim = await DynamicNamingStateRepository.claim(tx, {
              workspaceId,
              targetKind: "stream",
              targetId: locked.id,
              ownerId: sid,
              checkpoint: eligibility.checkpoint,
              messageCount: namingMessageCount,
              structureVersion: state.structureVersion,
              titleRevision: locked.displayNameRevision ?? 0,
              expectedVersion: state.version,
              leaseSeconds: DYNAMIC_NAMING_CLAIM_LEASE_SECONDS,
            })
            if (claim) {
              const currentSealedTitle = await E2eStreamsRepository.getSealedName(tx, workspaceId, locked.id)
              assignment.naming = {
                stateRevision: claim.version,
                titleRevision: locked.displayNameRevision ?? 0,
                checkpoint: eligibility.checkpoint,
                messageCount: namingMessageCount,
                forced: eligibility.forced,
                reason: claim.claimReason!,
                ...(currentSealedTitle
                  ? {
                      currentSealedTitle: {
                        ciphertext: currentSealedTitle.ciphertext,
                        envelope: currentSealedTitle.envelope as EnclaveStreamEnvelope,
                      },
                    }
                  : {}),
              }
            }
          }
        }
      }

      await EnclaveInvocationsRepository.attachSession(tx, { workspaceId, id: invocation.id, sessionId: sid })
      await this.insertStartedEvent(tx, {
        workspaceId,
        stream: triggerStream,
        sessionId: sid,
        personaName: persona.name,
        triggerMessageId: triggerId,
        startedAt: created.createdAt,
      })
      return created
    })
    if (!session) return completeAsNoOp("another session is running for this stream")

    logger.info({ workspaceId, streamId, sessionId: sid, keyId }, "Enclave turn claimed")
    return { kind: "assignment", assignment }
  }

  private async insertStartedEvent(
    tx: Querier,
    params: {
      workspaceId: string
      stream: { id: string; rootStreamId: string | null }
      sessionId: string
      personaName: string
      triggerMessageId: string
      startedAt: Date
    }
  ): Promise<void> {
    const startedEvent = await StreamEventRepository.insert(tx, {
      id: eventId(),
      workspaceId: params.workspaceId,
      streamId: params.stream.id,
      eventType: "agent_session:started",
      payload: {
        sessionId: params.sessionId,
        personaId: ARIADNE_AGENT_ID,
        personaName: params.personaName,
        triggerMessageId: params.triggerMessageId,
        rerunContext: null,
        startedAt: params.startedAt.toISOString(),
      },
      actorId: ARIADNE_AGENT_ID,
      actorType: "persona",
    })
    await OutboxRepository.insert(tx, "agent_session:started", {
      workspaceId: params.workspaceId,
      streamId: params.stream.id,
      rootStreamId: params.stream.rootStreamId ?? params.stream.id,
      event: startedEvent,
    })
  }

  private async loadAttachmentCiphertexts(
    workspaceId: string,
    messageIds: string[]
  ): Promise<{ attachmentId: string; ciphertext: string }[]> {
    const byMessage = await AttachmentRepository.findByMessageIds(this.pool, workspaceId, messageIds)
    const e2eRows = messageIds.flatMap((id) => (byMessage.get(id) ?? []).filter((a) => a.e2eOnly))
    if (e2eRows.length === 0) return []

    const results = await Promise.all(
      e2eRows.map(async (a) => {
        if (a.sizeBytes > MAX_INLINE_ATTACHMENT_BYTES) {
          logger.warn(
            { attachmentId: a.id, sizeBytes: a.sizeBytes, cap: MAX_INLINE_ATTACHMENT_BYTES },
            "enclave claim: attachment exceeds inline cap; skipping"
          )
          return null
        }
        try {
          const bytes = await this.storage.getObject(a.storagePath)
          return { attachmentId: a.id, ciphertext: bytes.toString("base64") }
        } catch (err) {
          logger.warn({ err, attachmentId: a.id }, "enclave claim: failed to read attachment ciphertext; skipping")
          return null
        }
      })
    )
    const loaded = results.filter((r): r is { attachmentId: string; ciphertext: string } => r !== null)

    const shipped: { attachmentId: string; ciphertext: string }[] = []
    let totalChars = 0
    for (const item of loaded) {
      if (shipped.length >= MAX_INLINE_ATTACHMENT_COUNT) {
        logger.warn(
          { attachmentId: item.attachmentId, cap: MAX_INLINE_ATTACHMENT_COUNT },
          "enclave claim: inline attachment count cap reached; skipping remaining file"
        )
        continue
      }
      if (totalChars + item.ciphertext.length > MAX_INLINE_TOTAL_BASE64_CHARS) {
        logger.warn(
          { attachmentId: item.attachmentId, totalChars, cap: MAX_INLINE_TOTAL_BASE64_CHARS },
          "enclave claim: inline attachment budget exhausted; skipping remaining file"
        )
        continue
      }
      shipped.push(item)
      totalChars += item.ciphertext.length
    }
    return shipped
  }
}

export async function enqueueEnclaveInvocation(
  db: Querier,
  params: {
    workspaceId: string
    streamId: string
    rootStreamId: string
    messageId: string
    triggeredBy: string
    reopen?: boolean
  }
): Promise<void> {
  const row = {
    id: enclaveInvocationId(),
    workspaceId: params.workspaceId,
    streamId: params.streamId,
    rootStreamId: params.rootStreamId,
    messageId: params.messageId,
    triggeredBy: params.triggeredBy,
  }
  const enqueued = params.reopen
    ? await EnclaveInvocationsRepository.insertOrReopen(db, row)
    : await EnclaveInvocationsRepository.insertPending(db, row)
  if (enqueued) await notifyEnclaveInvocationAvailable(db)
}
