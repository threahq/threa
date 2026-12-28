import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import {
  AGENT_STEP_TYPES,
  AuthorTypes,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  ENCLAVE_CALLBACK_TOKEN_HEADER,
  ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
  TitleSources,
  EnclaveNamingDecisionSchema,
  type EnclaveMidTurnMessage,
  type EnclaveMidTurnMessagesResponse,
  type EnclaveSealedMessage,
  type EnclaveSessionHeartbeatResponse,
  type EnclaveStreamEnvelope,
  type JSONContent,
  AgentSessionStatuses,
} from "@threahq/types"
import { buildTranscriptAad, isAadFor } from "@threahq/crypto"
import { withTransaction } from "../../db"
import { eventId, agentConversationSummaryId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import { HttpError } from "../../lib/errors"
import {
  AgentSessionRepository,
  ConversationSummaryRepository,
  PersonaRepository,
  ARIADNE_AGENT_ID,
  getBuiltInAgentConfig,
  assertSessionRunning as assertRunning,
  verifyCallbackToken,
  assertReplyKeyGeneration as assertReplyGeneration,
  failSessionWithLifecycle,
  type AgentSession,
} from "../agents"
import { UserRepository } from "../workspaces"
import { assertStreamWritable, StreamRepository, StreamEventRepository } from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { serializeTraceStep } from "../public-api"
import { MessageRepository, type EventService } from "../messaging"
import {
  DYNAMIC_NAMING_CLAIM_LEASE_SECONDS,
  DynamicNamingStateRepository,
  getNamingEligibility,
} from "../dynamic-naming"
import type { AICostServiceLike } from "../ai-usage"
import { ENCLAVE_AGENT_FUNCTION_ID, enqueueEnclaveInvocation } from "./claim-service"
import { EnclaveInvocationsRepository, ENCLAVE_CLAIM_TTL_SECONDS } from "./invocations-repository"
import type { ModelRegistry } from "@threahq/agent-runtime"

async function resolveInitiatingUserId(db: Pool | PoolClient, session: AgentSession): Promise<string> {
  if (!session.triggerMessageId) {
    throw new HttpError("Enclave session has no initiating user", { status: 403, code: "STREAM_READ_ONLY" })
  }
  const trigger = await MessageRepository.findById(db, session.workspaceId, session.triggerMessageId)
  if (!trigger || trigger.authorType !== AuthorTypes.USER) {
    throw new HttpError("Enclave session has no initiating user", { status: 403, code: "STREAM_READ_ONLY" })
  }
  return trigger.authorId
}

const E2E_PLACEHOLDER_CONTENT_JSON: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: E2E_PLACEHOLDER_CONTENT_MARKDOWN }] }],
}

const streamEnvelopeSchema = z.object({
  v: z.number(),
  keyGeneration: z.number().int().min(0),
  iv: z.base64().min(1),
  aad: z.base64().min(1),
})

const messageSchema = z.object({
  messageId: z.string().min(1),
  ciphertext: z.base64().min(1),
  envelope: streamEnvelopeSchema,
})

const sealedSummarySchema = z.object({
  ciphertext: z.base64().min(1),
  envelope: streamEnvelopeSchema,
  lastSummarizedSequence: z.string().regex(/^\d+$/),
})

const turnUsageSchema = z.object({
  promptTokens: z.number().optional(),
  completionTokens: z.number().optional(),
  cost: z.number().optional(),
})

const completeSchema = z.object({
  messageIds: z.array(z.string().min(1)).max(64),
  model: z.string().min(1),
  usage: turnUsageSchema.optional(),
  lastProcessedSequence: z.string().regex(/^\d+$/).optional(),
  sealedTranscript: z.unknown().optional(),
})

const sealedTranscriptSchema = z.object({
  ciphertext: z.base64().min(1),
  envelope: streamEnvelopeSchema,
})

function acceptSealedTranscript(
  session: AgentSession,
  rootStreamId: string | null,
  raw: unknown
): EnclaveSealedMessage | null {
  if (raw === undefined) return null
  const reject = (reason: string) => {
    logger.warn({ sessionId: session.id, reason }, "Sealed transcript rejected; the session completes without it")
    return null
  }
  const parsed = sealedTranscriptSchema.safeParse(raw)
  if (!parsed.success) return reject("malformed")
  const { ciphertext, envelope } = parsed.data
  if (Buffer.byteLength(ciphertext, "base64") > ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES) return reject("oversize")
  if (rootStreamId === null) return reject("stream_gone")
  const keyGeneration = session.replyKeyGeneration
  if (keyGeneration == null || envelope.keyGeneration !== keyGeneration) return reject("wrong_key_generation")
  const expectedAad = buildTranscriptAad({
    rootStreamId,
    streamId: session.streamId,
    sessionId: session.id,
    keyGeneration,
  })
  if (!isAadFor(envelope.aad, expectedAad)) return reject("wrong_seal")
  return { ciphertext, envelope }
}

const failSchema = z.object({
  errorName: z.string().min(1).max(200),
  model: z.string().min(1).optional(),
  usage: turnUsageSchema.optional(),
})

const sealedStepSchema = z.object({
  stepId: z.string().min(1),
  stepType: z.enum(AGENT_STEP_TYPES),
  messageId: z.string().min(1).optional(),
  ciphertext: z.base64().min(1),
  envelope: streamEnvelopeSchema,
  durationMs: z.number().int().min(0).optional(),
})

const sealedStepStartSchema = z.object({
  stepId: z.string().min(1),
  stepType: z.enum(AGENT_STEP_TYPES),
  messageId: z.string().min(1).optional(),
  ciphertext: z.base64().min(1).optional(),
  envelope: streamEnvelopeSchema.optional(),
})

const sealedSubstepSchema = z.object({
  stepType: z.enum(AGENT_STEP_TYPES),
  ciphertext: z.base64().min(1),
  envelope: streamEnvelopeSchema,
  stepId: z.string().min(1).optional(),
  snapshotCiphertext: z.base64().min(1).optional(),
  snapshotEnvelope: streamEnvelopeSchema.optional(),
})

const pollAfterSchema = z.object({
  after: z.string().regex(/^\d+$/).optional(),
})

interface Dependencies {
  pool: Pool
  eventService: EventService
  io: Server
  costService: AICostServiceLike
  modelRegistry: Pick<ModelRegistry, "modelIdOf">
}

function assertCallbackBound(session: AgentSession, req: Request): void {
  verifyCallbackToken(session, req.header(ENCLAVE_CALLBACK_TOKEN_HEADER))
}

function emitInlineProgress(
  io: Server,
  session: AgentSession,
  workspaceId: string,
  stepCount: number,
  currentStepType: string | null
): void {
  const personaName = getBuiltInAgentConfig(session.personaId)?.name ?? "Ariadne"
  io.to(`ws:${workspaceId}:stream:${session.streamId}`).emit("agent_session:progress", {
    workspaceId,
    streamId: session.streamId,
    sessionId: session.id,
    triggerMessageId: session.triggerMessageId,
    personaName,
    stepCount,
    messageCount: 0,
    currentStepType,
  })
}

export function createEnclaveSessionHandlers({ pool, eventService, io, costService, modelRegistry }: Dependencies) {
  const terminalizeGeneratedDenial = async (req: Request, error: unknown): Promise<never> => {
    const denial = error as { code?: string; details?: { reason?: string } }
    if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
    const sessionId = req.params.id
    const session = sessionId ? await AgentSessionRepository.findByIdForCallback(pool, sessionId) : null
    const reason =
      denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : (denial.details?.reason ?? "missing_initiating_user")
    const terminalError = `STREAM_READ_ONLY:${reason}`
    if (session?.status === AgentSessionStatuses.RUNNING) {
      await failSessionWithLifecycle(pool, io, session, terminalError, async (tx) => {
        await EnclaveInvocationsRepository.failBySession(tx, {
          workspaceId: session.workspaceId,
          sessionId: session.id,
          errorMessage: terminalError,
        })
        await DynamicNamingStateRepository.releaseOwnedClaim(tx, session.workspaceId, session.id)
      })
    }
    throw error
  }

  const guardGenerated =
    (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await handler(req, res)
      } catch (error) {
        await terminalizeGeneratedDenial(req, error)
      }
    }

  return {
    async heartbeat(req: Request, res: Response) {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })
      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      if (!session) {
        const response: EnclaveSessionHeartbeatResponse = { abort: false }
        res.status(200).json(response)
        return
      }
      assertCallbackBound(session, req)
      await AgentSessionRepository.updateHeartbeat(pool, session.workspaceId, id)
      await EnclaveInvocationsRepository.renewBySession(pool, {
        workspaceId: session.workspaceId,
        sessionId: id,
        claimTtlSeconds: ENCLAVE_CLAIM_TTL_SECONDS,
      })
      await DynamicNamingStateRepository.renewOwnedClaimLease(pool, {
        workspaceId: session.workspaceId,
        ownerId: id,
        leaseSeconds: DYNAMIC_NAMING_CLAIM_LEASE_SECONDS,
      })
      const response: EnclaveSessionHeartbeatResponse = { abort: session.abortRequestedAt != null }
      res.status(200).json(response)
    },

    message: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = messageSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      assertReplyGeneration(session, parsed.data.envelope)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      const reply = parsed.data
      await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await eventService.createMessageForPrincipalInTransaction(
          tx,
          { kind: "user", userId: initiatingUserId },
          {
            id: reply.messageId,
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            sessionId: id,
            authorId: session.personaId,
            authorType: AuthorTypes.PERSONA,
            contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
            contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
            ciphertext: Buffer.from(reply.ciphertext, "base64"),
            envelope: reply.envelope,
            e2eVersion: 2,
            accessibleStreamIds: [session.streamId],
            clientMessageId: `enclave-reply:${id}:${reply.messageId}`,
          }
        )
      })

      res.status(204).end()
    }),

    async pollMessages(req: Request, res: Response) {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = pollAfterSchema.safeParse(req.query)
      if (!parsed.success) throw new HttpError("Invalid query", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      const triggerSeq = session.triggerMessageId
        ? await StreamEventRepository.getMessageSequence(
            pool,
            session.workspaceId,
            session.streamId,
            session.triggerMessageId
          )
        : null
      if (triggerSeq === null) {
        logger.warn(
          { sessionId: id, streamId: session.streamId },
          "Interjection poll: no trigger sequence; returning no messages"
        )
        const empty: EnclaveMidTurnMessagesResponse = { messages: [] }
        res.status(200).json(empty)
        return
      }

      const requested = parsed.data.after ? BigInt(parsed.data.after) : 0n
      const effectiveAfter = requested > triggerSeq ? requested : triggerSeq

      const events = await StreamEventRepository.list(pool, session.workspaceId, session.streamId, {
        types: ["message_created"],
        afterSequence: effectiveAfter,
        limit: 50,
      })
      const incoming = events.filter((event) => event.actorId !== session.personaId)

      const messageIds = incoming
        .map((event) => (event.payload as { messageId?: string }).messageId)
        .filter((messageId): messageId is string => typeof messageId === "string")
      const messagesById = await MessageRepository.findByIds(pool, session.workspaceId, messageIds)

      const userIds = [...new Set(incoming.filter((e) => e.actorType === "user" && e.actorId).map((e) => e.actorId!))]
      const personaIds = [
        ...new Set(incoming.filter((e) => e.actorType === "persona" && e.actorId).map((e) => e.actorId!)),
      ]
      const [members, personas] = await Promise.all([
        userIds.length > 0 ? UserRepository.findByIds(pool, stream.workspaceId, userIds) : Promise.resolve([]),
        personaIds.length > 0 ? PersonaRepository.findByIds(pool, stream.workspaceId, personaIds) : Promise.resolve([]),
      ])
      const names = new Map<string, string>()
      for (const m of members) names.set(m.id, m.name)
      for (const p of personas) names.set(p.id, p.name)

      const messages = incoming.flatMap<EnclaveMidTurnMessage>((event) => {
        const messageId = (event.payload as { messageId?: string }).messageId
        if (!messageId) return []
        const message = messagesById.get(messageId)
        if (!message?.ciphertext || !message.envelope) return []
        const authorId = event.actorId ?? message.authorId ?? "system"
        const authorType = event.actorType ?? message.authorType ?? AuthorTypes.SYSTEM
        const authorName = names.get(authorId) ?? (authorType === AuthorTypes.SYSTEM ? "System" : "Unknown")
        return [
          {
            messageId,
            ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
            sequence: event.sequence.toString(),
            authorId,
            authorType,
            authorName,
            createdAt: event.createdAt.toISOString(),
            ciphertext: message.ciphertext.toString("base64"),
            envelope: message.envelope as EnclaveStreamEnvelope,
          },
        ]
      })

      const response: EnclaveMidTurnMessagesResponse = { messages }
      res.status(200).json(response)
    },

    namingDecision: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })
      const parsed = EnclaveNamingDecisionSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      if (parsed.data.action === "rename") {
        assertReplyGeneration(session, parsed.data.sealedReplacement.envelope)
        const expectedAad = Buffer.from(
          `${session.streamId}|name|${parsed.data.sealedReplacement.envelope.keyGeneration}`,
          "utf8"
        ).toString("base64")
        if (parsed.data.sealedReplacement.envelope.aad !== expectedAad) {
          throw new HttpError("Invalid sealed name binding", { status: 400, code: "VALIDATION_ERROR" })
        }
      }

      const streamSnapshot = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!streamSnapshot) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await assertStreamWritable(tx, {
          workspaceId: streamSnapshot.workspaceId,
          streamId: session.streamId,
          principal: { kind: "user", userId: initiatingUserId },
        })
        const stream = await StreamRepository.findByIdForUpdateBlocking(tx, session.workspaceId, session.streamId)
        if (!stream) return
        const decision = parsed.data
        const source = stream.displayNameSource ?? (stream.displayName ? TitleSources.LEGACY : null)
        if (source !== null && source !== TitleSources.GENERATED) {
          await DynamicNamingStateRepository.releaseOwnedClaim(tx, session.workspaceId, id)
          return
        }
        const state = await DynamicNamingStateRepository.find(tx, stream.workspaceId, "stream", stream.id)
        if (
          !state ||
          state.claimOwnerId !== id ||
          state.version !== decision.observedStateRevision ||
          state.claimTitleRevision !== decision.observedTitleRevision ||
          (stream.displayNameRevision ?? 0) !== decision.observedTitleRevision
        )
          return
        const stats = await MessageRepository.getNamingStats(tx, session.workspaceId, stream.id)
        if (stats.count < decision.observedMessageCount) return
        const eligibility = getNamingEligibility(
          {
            lastEvaluatedMessageCount: state.lastEvaluatedMessageCount,
            consecutiveKeeps: state.consecutiveKeeps,
            completed: state.completedAt !== null,
            structureVersion: state.structureVersion,
            lastEvaluatedStructureVersion: state.lastEvaluatedStructureVersion,
          },
          decision.observedMessageCount
        )
        if (!eligibility.eligible || eligibility.checkpoint !== decision.observedCheckpoint) return
        if (
          decision.action === "keep" &&
          !(await E2eStreamsRepository.getSealedName(tx, stream.workspaceId, stream.id))
        ) {
          await DynamicNamingStateRepository.releaseOwnedClaim(tx, session.workspaceId, id)
          return
        }

        const observedState = await DynamicNamingStateRepository.advanceOwnedClaimObservation(tx, {
          workspaceId: session.workspaceId,
          ownerId: id,
          token: state.claimToken!,
          expectedVersion: state.version,
          checkpoint: decision.observedCheckpoint,
          messageCount: decision.observedMessageCount,
        })
        if (!observedState) return
        const applied = await DynamicNamingStateRepository.applyDecision(tx, {
          workspaceId: stream.workspaceId,
          targetKind: "stream",
          targetId: stream.id,
          token: state.claimToken!,
          expectedVersion: observedState.version,
          titleRevision: decision.observedTitleRevision,
          decision:
            decision.action === "rename" ? { action: "rename", title: "[sealed]" } : { action: decision.action },
        })
        if (!applied) return
        if (decision.action !== "rename") return

        const updated = await StreamRepository.updateDisplayName(tx, {
          workspaceId: stream.workspaceId,
          streamId: stream.id,
          displayName: null,
          source: TitleSources.GENERATED,
          expectedRevision: decision.observedTitleRevision,
          expectedSource: source,
        })
        if (!updated) throw new Error("E2E naming title CAS failed after state claim was consumed")
        const stored = await E2eStreamsRepository.updateSealedName(tx, stream.workspaceId, stream.id, {
          ciphertext: decision.sealedReplacement.ciphertext,
          envelope: decision.sealedReplacement.envelope,
        })
        if (!stored) throw new Error("E2E naming decision target disappeared")
        const projected = await StreamRepository.findById(tx, session.workspaceId, stream.id)
        if (!projected) throw new Error("E2E naming stream disappeared after title update")
        await OutboxRepository.insert(tx, "stream:updated", {
          workspaceId: projected.workspaceId,
          streamId: projected.id,
          stream: projected,
        })
      })

      res.status(204).end()
    }),

    sealedSummary: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = sealedSummarySchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      assertReplyGeneration(session, parsed.data.envelope)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await assertStreamWritable(tx, {
          workspaceId: stream.workspaceId,
          streamId: session.streamId,
          principal: { kind: "user", userId: initiatingUserId },
        })
        await ConversationSummaryRepository.upsert(tx, {
          id: agentConversationSummaryId(),
          workspaceId: stream.workspaceId,
          streamId: session.streamId,
          personaId: ARIADNE_AGENT_ID,
          sealed: {
            ciphertext: parsed.data.ciphertext,
            envelope: parsed.data.envelope,
            keyGeneration: parsed.data.envelope.keyGeneration,
          },
          lastSummarizedSequence: BigInt(parsed.data.lastSummarizedSequence),
        })
      })

      res.status(204).end()
    }),

    stepStarted: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = sealedStepStartSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      assertReplyGeneration(session, parsed.data.envelope)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      const step = parsed.data

      const persisted = await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await assertStreamWritable(tx, {
          workspaceId: stream.workspaceId,
          streamId: session.streamId,
          principal: { kind: "user", userId: initiatingUserId },
        })
        const created = await AgentSessionRepository.appendStep(tx, session.workspaceId, {
          id: step.stepId,
          sessionId: id,
          stepType: step.stepType,
          messageId: step.messageId,
          contentCiphertext: step.ciphertext,
          contentEnvelope: step.envelope,
          startedAt: new Date(),
        })
        await AgentSessionRepository.updateCurrentStepType(tx, session.workspaceId, id, step.stepType)
        return created
      })

      io.to(`ws:${stream.workspaceId}:agent_session:${id}`).emit("agent_session:step:started", {
        sessionId: id,
        step: serializeTraceStep(persisted),
      })

      emitInlineProgress(io, session, stream.workspaceId, persisted.stepNumber, persisted.stepType)

      res.status(204).end()
    }),

    steps: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = sealedStepSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      assertReplyGeneration(session, parsed.data.envelope)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      const step = parsed.data
      const completedAt = new Date()

      let persisted = await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await assertStreamWritable(tx, {
          workspaceId: stream.workspaceId,
          streamId: session.streamId,
          principal: { kind: "user", userId: initiatingUserId },
        })
        return AgentSessionRepository.updateStep(tx, session.workspaceId, step.stepId, {
          contentCiphertext: step.ciphertext,
          contentEnvelope: step.envelope,
          messageId: step.messageId,
          completedAt,
        })
      })

      if (!persisted) {
        const startedAt = new Date(completedAt.getTime() - (step.durationMs ?? 0))
        persisted = await withTransaction(pool, async (tx) => {
          const initiatingUserId = await resolveInitiatingUserId(tx, session)
          await assertStreamWritable(tx, {
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            principal: { kind: "user", userId: initiatingUserId },
          })
          const created = await AgentSessionRepository.appendStep(tx, session.workspaceId, {
            id: step.stepId,
            sessionId: id,
            stepType: step.stepType,
            messageId: step.messageId,
            contentCiphertext: step.ciphertext,
            contentEnvelope: step.envelope,
            startedAt,
            completedAt,
          })
          await AgentSessionRepository.updateCurrentStepType(tx, session.workspaceId, id, step.stepType)
          return created
        })
        emitInlineProgress(io, session, stream.workspaceId, persisted.stepNumber, persisted.stepType)
      }

      io.to(`ws:${stream.workspaceId}:agent_session:${id}`).emit("agent_session:step:completed", {
        sessionId: id,
        step: serializeTraceStep(persisted),
      })

      res.status(204).end()
    }),

    substep: guardGenerated(async (req: Request, res: Response) => {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = sealedSubstepSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)
      assertReplyGeneration(session, parsed.data.envelope)
      assertReplyGeneration(session, parsed.data.snapshotEnvelope)
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      if (!stream) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })

      const sub = parsed.data

      await withTransaction(pool, async (tx) => {
        const initiatingUserId = await resolveInitiatingUserId(tx, session)
        await assertStreamWritable(tx, {
          workspaceId: stream.workspaceId,
          streamId: session.streamId,
          principal: { kind: "user", userId: initiatingUserId },
        })
        if (sub.stepId && sub.snapshotCiphertext && sub.snapshotEnvelope) {
          await AgentSessionRepository.updateStep(tx, session.workspaceId, sub.stepId, {
            contentCiphertext: sub.snapshotCiphertext,
            contentEnvelope: sub.snapshotEnvelope,
            requireRunning: true,
          })
        }
      })

      const payload = {
        workspaceId: stream.workspaceId,
        streamId: session.streamId,
        sessionId: id,
        triggerMessageId: session.triggerMessageId,
        stepType: sub.stepType,
        ciphertext: sub.ciphertext,
        envelope: sub.envelope,
        updatedAt: new Date().toISOString(),
      }
      io.to(`ws:${stream.workspaceId}:stream:${session.streamId}`).emit("agent_session:substep", payload)
      io.to(`ws:${stream.workspaceId}:agent_session:${id}`).emit("agent_session:substep", payload)

      res.status(204).end()
    }),

    async complete(req: Request, res: Response) {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = completeSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      if (session?.status === AgentSessionStatuses.COMPLETED) {
        res.status(200).json({ status: "already_completed" })
        return
      }
      assertRunning(session)
      assertCallbackBound(session, req)

      const messageIds = parsed.data.messageIds
      const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
      const completedAt = new Date()
      const shownThrough = session.lastSeenSequence ?? 0n
      const reported = parsed.data.lastProcessedSequence ? BigInt(parsed.data.lastProcessedSequence) : 0n
      const sealedTranscript = acceptSealedTranscript(
        session,
        stream ? (stream.rootStreamId ?? stream.id) : null,
        parsed.data.sealedTranscript
      )

      const committed = await withTransaction(pool, async (tx) => {
        const completed = await AgentSessionRepository.completeSession(tx, session.workspaceId, id, {
          lastSeenSequence: reported > shownThrough ? reported : shownThrough,
          responseMessageId: messageIds[0] ?? null,
          sentMessageIds: messageIds,
          sealedTranscript,
        })
        if (!completed) return false
        await EnclaveInvocationsRepository.completeBySession(tx, session.workspaceId, id)
        await DynamicNamingStateRepository.releaseOwnedClaim(tx, session.workspaceId, id)
        if (stream) {
          const steps = await AgentSessionRepository.findStepsBySession(tx, session.workspaceId, id)
          const completedEvent = await StreamEventRepository.insert(tx, {
            id: eventId(),
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            eventType: "agent_session:completed",
            payload: {
              sessionId: id,
              stepCount: steps.length,
              messageCount: messageIds.length,
              duration: completedAt.getTime() - session.createdAt.getTime(),
              completedAt: completedAt.toISOString(),
            },
            actorId: session.personaId,
            actorType: "persona",
          })
          await OutboxRepository.insert(tx, "agent_session:completed", {
            workspaceId: stream.workspaceId,
            streamId: session.streamId,
            rootStreamId: stream.rootStreamId ?? stream.id,
            event: completedEvent,
          })
        }
        return true
      })

      if (committed && stream && parsed.data.usage) {
        await recordEnclaveUsage(pool, costService, modelRegistry, {
          session,
          workspaceId: stream.workspaceId,
          model: parsed.data.model,
          usage: parsed.data.usage,
        })
      }

      if (committed && stream && session.triggerMessageId) {
        try {
          const triggerSeq = await StreamEventRepository.getMessageSequence(
            pool,
            session.workspaceId,
            session.streamId,
            session.triggerMessageId
          )
          if (triggerSeq !== null) {
            const seenBoundary = reported > triggerSeq ? reported : triggerSeq
            const unseen = await StreamEventRepository.getLatestUnseenUserMessage(
              pool,
              session.workspaceId,
              session.streamId,
              seenBoundary
            )
            if (unseen) {
              await withTransaction(pool, async (tx) => {
                await assertStreamWritable(tx, {
                  workspaceId: stream.workspaceId,
                  streamId: session.streamId,
                  principal: { kind: "user", userId: unseen.authorId },
                })
                await enqueueEnclaveInvocation(tx, {
                  workspaceId: stream.workspaceId,
                  streamId: session.streamId,
                  rootStreamId: stream.rootStreamId ?? session.streamId,
                  messageId: unseen.messageId,
                  triggeredBy: unseen.authorId,
                  reopen: true,
                })
              })
            }
          }
        } catch (err) {
          logger.error(
            { err, sessionId: id, streamId: session.streamId },
            "Enclave interjection follow-up dispatch failed"
          )
        }
      }

      res.status(204).end()
    },

    async fail(req: Request, res: Response) {
      const id = req.params.id
      if (!id) throw new HttpError("Missing session id", { status: 400, code: "VALIDATION_ERROR" })

      const parsed = failSchema.safeParse(req.body)
      if (!parsed.success) throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })

      const session = await AgentSessionRepository.findByIdForCallback(pool, id)
      assertRunning(session)
      assertCallbackBound(session, req)

      const error = `Enclave session failed: ${parsed.data.errorName}`
      const won = await failSessionWithLifecycle(pool, io, session, error, async (tx) => {
        await EnclaveInvocationsRepository.failBySession(tx, {
          workspaceId: session.workspaceId,
          sessionId: id,
          errorMessage: error,
        })
        await DynamicNamingStateRepository.releaseOwnedClaim(tx, session.workspaceId, id)
      })

      const { model, usage } = parsed.data
      if (won && model && usage) {
        const stream = await StreamRepository.findById(pool, session.workspaceId, session.streamId)
        if (stream)
          await recordEnclaveUsage(pool, costService, modelRegistry, {
            session,
            workspaceId: stream.workspaceId,
            model,
            usage,
          })
      }

      res.status(204).end()
    },
  }
}

async function recordEnclaveUsage(
  pool: Pool,
  costService: AICostServiceLike,
  modelRegistry: Pick<ModelRegistry, "modelIdOf">,
  params: {
    session: { id: string; streamId: string; triggerMessageId: string | null }
    workspaceId: string
    model: string
    usage: z.infer<typeof turnUsageSchema>
  }
): Promise<void> {
  const { session, usage } = params
  try {
    if (!session.triggerMessageId) throw new Error("Enclave session requires a message source")
    const triggerMessage = await MessageRepository.findById(pool, params.workspaceId, session.triggerMessageId)
    await costService.recordUsage({
      workspaceId: params.workspaceId,
      userId: triggerMessage?.authorId,
      sessionId: session.id,
      functionId: ENCLAVE_AGENT_FUNCTION_ID,
      model: modelRegistry.modelIdOf(`openrouter:${params.model}`) ?? params.model,
      provider: "openrouter",
      origin: "user",
      usage: {
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0),
        cost: usage.cost,
      },
    })
  } catch (err) {
    logger.error({ err, sessionId: session.id, streamId: session.streamId }, "Enclave usage recording failed")
  }
}
