import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import { withTransaction } from "../../db"
import { HttpError } from "@threahq/backend-common"
import { invocationClaimNotFound } from "./errors"
import {
  BotRuntimeKinds,
  type BotSessionStarterEventPayload,
  type BotInvocationCancellationReason,
  type InvocationInputUpdateWire,
  AgentSessionStatuses,
} from "@threahq/types"
import { resolveDeliveryVerdict, TrustTiers } from "@threahq/agent-runtime"
import {
  assertManifestAllows,
  findSessionStarter,
  isSessionStarter,
  type BotInvocation,
  type BotRuntimeInstance,
  type BotRuntimeService,
  type BotRuntimeWriteOps,
  type ApplyPresenceParams,
  type TouchPresenceParams,
  type RenewClaimParams,
  type RenewClaimResult,
  type RecordStepsParams,
  type RecordStepsResult,
  type RecordStepResult,
  type RecordSealedStepsParams,
  type RecordSealedStepsResult,
  resolveRuntimeKindConfig,
} from "../bot-runtimes"
import { authorizeSealedCallback, finalizeSealedStep } from "./sealed-callbacks"
import { E2eStreamsRepository, StreamE2eKeyWrapsRepository, resolveSealingContext } from "../e2e-streams"
import { MessageRepository } from "../messaging"
import { RuntimeE2eKeysRepository } from "../bot-runtimes"
import { buildSealedInputUpdate } from "./sealed-turn-context"
import { BotChannelAccessRepository, type BotChannelService } from "../api-keys"
import {
  AgentSessionRepository,
  emitAgentActivityEnded,
  failSessionWithLifecycleInTransaction,
  parentActivityTarget,
} from "../agents"
import { assertStreamWritable, StreamRepository } from "../streams"
import { BotRepository } from "./bot-repository"
import { botInvocationStepEvents, createBotInvocationTraceProjector } from "./trace-steps"
import { sanitizeInvocationStepContent, sanitizeStatusText } from "./sanitize"
import { logger } from "../../lib/logger"
import { groupToRoom, userGroup } from "../../lib/outbox"

export interface BotRuntimeWriteOpsDeps {
  pool: Pool
  io: Server
  botRuntimeService: BotRuntimeService
  botChannelService: BotChannelService
}

function cancelledRenewal(invocation: BotInvocation, reason: BotInvocationCancellationReason): RenewClaimResult {
  return {
    invocationId: invocation.id,
    status: "cancelled",
    claimExpiresAt: null,
    sourceRevision: invocation.sourceMessageRevision,
    reason,
  }
}

export function createBotRuntimeWriteOps(deps: BotRuntimeWriteOpsDeps): BotRuntimeWriteOps {
  const { pool, io, botRuntimeService } = deps

  async function broadcastBotPresence(
    workspaceId: string,
    botId: string,
    presence: BotRuntimeInstance | null
  ): Promise<void> {
    const streamIds = await BotChannelAccessRepository.getGrantedStreamIds(pool, workspaceId, botId)
    if (streamIds.length === 0) return
    const starter = isSessionStarter(presence?.capabilities)
    const links =
      presence && (starter || resolveRuntimeKindConfig(presence.runtimeKind).sessionLinking !== "none")
        ? await botRuntimeService.findActivePiRemoteSessionsForStreams({ workspaceId, botId, streamIds })
        : new Map<string, { instanceId: string; runtimeSessionId: string }>()
    const payload = {
      workspaceId,
      botId,
      presence: presence
        ? {
            botId: presence.botId,
            runtimeKind: presence.runtimeKind,
            instanceId: presence.instanceId,
            displayName: presence.displayName,
            status: presence.status,
            acceptingInvocations: presence.acceptingInvocations,
            statusText: presence.statusText,
            lastSeenAt: presence.lastSeenAt.toISOString(),
          }
        : null,
    }
    const runtimeSessionId =
      typeof presence?.capabilities.runtimeSessionId === "string" ? presence.capabilities.runtimeSessionId : null
    for (const streamId of streamIds) {
      const link = links.get(streamId)
      if (starter && link) continue
      const streamPresence =
        link && (!presence || presence.instanceId !== link.instanceId || runtimeSessionId !== link.runtimeSessionId)
          ? null
          : payload.presence
      io.to(`ws:${workspaceId}:stream:${streamId}`).emit("bot_runtime:presence", {
        ...payload,
        presence: streamPresence,
        streamId,
      })
    }
  }

  async function sendSessionStarterToOwner(workspaceId: string, botId: string): Promise<void> {
    const bot = await BotRepository.findById(pool, workspaceId, botId)
    if (bot?.type !== "personal") return
    const payload: BotSessionStarterEventPayload = {
      workspaceId,
      botId,
      starter: await findSessionStarter(pool, { workspaceId, botId }),
    }
    io.to(groupToRoom(workspaceId, userGroup(bot.ownerUserId))).emit("bot_runtime:session_starter", payload)
  }

  async function applyPresence(params: ApplyPresenceParams): Promise<BotRuntimeInstance> {
    const presence = await botRuntimeService.upsertPresenceFromBotKey({
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeKind: params.runtimeKind,
      instanceId: params.instanceId,
      displayName: params.displayName,
      status: params.status,
      acceptingInvocations: params.acceptingInvocations,
      capabilities: {
        ...(params.capabilities ?? {}),
        ...(params.runtimeSessionId ? { runtimeSessionId: params.runtimeSessionId } : {}),
      },
      manifest: params.manifest ?? null,
      statusText: sanitizeStatusText(params.statusText),
      publicKey: params.publicKey,
      publicKeyId: params.publicKeyId,
      e2eKeys: params.e2eKeys,
    })
    await broadcastBotPresence(params.workspaceId, params.botId, presence)
    if (isSessionStarter(presence.capabilities)) await sendSessionStarterToOwner(params.workspaceId, params.botId)
    return presence
  }

  async function touchPresence(params: TouchPresenceParams): Promise<void> {
    try {
      const presence = await botRuntimeService.upsertPresenceFromBotKey({
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: params.runtimeKind,
        instanceId: params.instanceId,
        status: params.status,
        acceptingInvocations: params.acceptingInvocations,
        capabilities: params.runtimeSessionId ? { runtimeSessionId: params.runtimeSessionId } : undefined,
        statusText: sanitizeStatusText(params.statusText),
        mergeCapabilities: true,
        retainBik: true,
        retainManifest: true,
      })
      await broadcastBotPresence(params.workspaceId, params.botId, presence)
    } catch (err) {
      logger.warn(
        { err, workspaceId: params.workspaceId, botId: params.botId },
        "Failed to update bot runtime presence"
      )
    }
  }

  async function keyGrantLossCancellation(db: PoolClient, control: BotInvocation): Promise<RenewClaimResult> {
    const cancelled = await botRuntimeService.cancelOwnedClaimForKeyGrantLossInTransaction(db, control)
    if (!cancelled) throw invocationClaimNotFound()
    return cancelledRenewal(cancelled, "key_grant_lost")
  }

  async function renewClaim(params: RenewClaimParams): Promise<RenewClaimResult> {
    const result = await withTransaction(
      pool,
      async (db) => {
        const renewed = await botRuntimeService.renewInvocationClaimInTransaction(db, params)
        if (!renewed) throw invocationClaimNotFound()
        if (renewed.status === "cancelled") {
          return cancelledRenewal(renewed, renewed.cancellationReason ?? "routing_changed")
        }

        let update: InvocationInputUpdateWire | undefined
        const sealing = await resolveSealingContext(db, {
          workspaceId: renewed.workspaceId,
          streamId: renewed.activeStreamId,
          actor: { kind: "bot", botId: renewed.actorId },
        })
        const verdict = resolveDeliveryVerdict({ trust: TrustTiers.THIRD_PARTY, sealing })
        if (verdict.delivery === "denied") return await keyGrantLossCancellation(db, renewed)
        const needsUpdate =
          params.knownSourceRevision != null && params.knownSourceRevision < renewed.sourceMessageRevision
        if (needsUpdate && verdict.delivery === "plaintext") {
          update = {
            delivery: "plaintext",
            sourceRevision: renewed.sourceMessageRevision,
            promptMarkdown: renewed.promptMarkdown,
            mentionedActorSlugs: renewed.mentionedActorSlugs,
          }
        } else if (needsUpdate && renewed.trigger !== "runtime-origin") {
          const bikKeyIds = await RuntimeE2eKeysRepository.listEligibleKeyIdsForInstance(db, {
            workspaceId: renewed.workspaceId,
            botId: renewed.actorId,
            instanceId: params.instanceId,
            streamId: renewed.rootStreamId,
          })
          const e2e = await E2eStreamsRepository.getByStreamId(db, renewed.workspaceId, renewed.rootStreamId)
          const wraps = await StreamE2eKeyWrapsRepository.listForStream(db, renewed.workspaceId, renewed.rootStreamId)
          const trigger = await MessageRepository.findInvocationSourceStateForShare(db, {
            workspaceId: renewed.workspaceId,
            messageId: renewed.sourceMessageId,
          })
          if (
            !trigger ||
            trigger.deleted ||
            trigger.streamId !== renewed.activeStreamId ||
            trigger.revision !== renewed.sourceMessageRevision
          ) {
            throw new HttpError("Invocation control state changed; retry renewal", {
              status: 409,
              code: "INVOCATION_CONTROL_RETRY",
            })
          }
          const sealedUpdate =
            bikKeyIds.length > 0 && e2e
              ? (buildSealedInputUpdate({
                  e2e,
                  bikKeyIds,
                  wraps,
                  trigger,
                  replySenderId: renewed.actorId,
                  sourceRevision: renewed.sourceMessageRevision,
                }) ?? undefined)
              : undefined
          if (!sealedUpdate) return await keyGrantLossCancellation(db, renewed)
          update = sealedUpdate
          const updatedSession = await AgentSessionRepository.updateInvocationReplyKeyGeneration(db, {
            workspaceId: renewed.workspaceId,
            invocationId: renewed.id,
            replyKeyGeneration: sealedUpdate.reply.keyGeneration,
          })
          if (!updatedSession) {
            throw new HttpError("Invocation session not found", { status: 409, code: "INVOCATION_CONTROL_RETRY" })
          }
        }
        return {
          invocationId: renewed.id,
          status: "active" as const,
          claimExpiresAt: renewed.claimExpiresAt!.toISOString(),
          sourceRevision: renewed.sourceMessageRevision,
          ...(update ? { update } : {}),
        }
      },
      { isolation: "repeatable read" }
    )
    await AgentSessionRepository.updateHeartbeat(pool, params.workspaceId, params.invocationId)
    return result
  }

  async function terminalizeTraceDenial(params: {
    workspaceId: string
    botId: string
    invocationId: string
    claimToken: string
    instanceId?: string
    error: unknown
  }): Promise<void> {
    const denial = params.error as { code?: string; details?: { reason?: string } }
    if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") return
    const reason = denial.code === "STREAM_NOT_FOUND" ? "not_a_member" : (denial.details?.reason ?? "not_a_member")
    const terminalError = `STREAM_READ_ONLY:${reason}`
    const terminalized = await withTransaction(pool, async (tx) => {
      const claim = params.instanceId
        ? await botRuntimeService.findActiveClaimForUpdate(tx, {
            workspaceId: params.workspaceId,
            botId: params.botId,
            invocationId: params.invocationId,
            instanceId: params.instanceId,
            claimToken: params.claimToken,
          })
        : await botRuntimeService.findActiveClaimForUpdateByToken(tx, {
            workspaceId: params.workspaceId,
            botId: params.botId,
            invocationId: params.invocationId,
            claimToken: params.claimToken,
          })
      if (!claim) return null
      const failedClaim = await botRuntimeService.failInvocationInTransaction(tx, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        invocationId: params.invocationId,
        instanceId: params.instanceId,
        claimToken: params.claimToken,
        errorMessage: terminalError,
      })
      if (!failedClaim) return null
      const session = await AgentSessionRepository.findById(tx, params.workspaceId, claim.id)
      if (!session || session.status !== AgentSessionStatuses.RUNNING) return null
      const stream = await StreamRepository.findById(tx, session.workspaceId, session.streamId)
      const won = await failSessionWithLifecycleInTransaction(tx, session, stream, terminalError)
      return won && stream
        ? {
            workspaceId: stream.workspaceId,
            sessionId: session.id,
            streamId: stream.id,
            parentStreamId: stream.rootStreamId,
            triggerMessageId: claim.sourceMessageId,
          }
        : null
    })
    if (terminalized) emitAgentActivityEnded(io, terminalized)
  }

  async function recordSteps(params: RecordStepsParams): Promise<RecordStepsResult> {
    let result
    try {
      result = await withTransaction(pool, async (tx) => {
        const callbackParams = {
          workspaceId: params.workspaceId,
          botId: params.botId,
          invocationId: params.invocationId,
          instanceId: params.instanceId,
          claimToken: params.claimToken,
        }
        const snapshot = await botRuntimeService.findInvocationForCallback(tx, callbackParams)
        if (!snapshot || snapshot.status !== "claimed") {
          throw invocationClaimNotFound()
        }
        const session = await AgentSessionRepository.findById(tx, params.workspaceId, params.invocationId)
        if (!session || session.streamId !== snapshot.responseStreamId) {
          throw new HttpError("Invocation has no agent session; steps are not recorded", {
            status: 409,
            code: "INVOCATION_SESSION_MISSING",
          })
        }
        const authority = await assertStreamWritable(tx, {
          workspaceId: params.workspaceId,
          streamId: snapshot.responseStreamId,
          principal: { kind: "bot", botId: params.botId },
        })
        const claim = await botRuntimeService.findActiveClaimForUpdate(tx, callbackParams)
        if (!claim || claim.responseStreamId !== snapshot.responseStreamId) {
          throw invocationClaimNotFound()
        }
        if (await E2eStreamsRepository.isE2eStream(tx, params.workspaceId, claim.responseStreamId)) {
          throw new HttpError("Stream is end-to-end encrypted; use the sealed-steps endpoint", {
            status: 400,
            code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
          })
        }
        const [bot, runtimePresence] = await Promise.all([
          BotRepository.findById(tx, params.workspaceId, params.botId),
          botRuntimeService.findPresenceByInstance({
            workspaceId: params.workspaceId,
            botId: params.botId,
            instanceId: params.instanceId,
          }),
        ])
        assertManifestAllows(runtimePresence?.manifest ?? null, "trace")
        const { projector, sink } = createBotInvocationTraceProjector({
          pool: tx,
          io,
          workspaceId: params.workspaceId,
          sessionId: claim.id,
          streamId: claim.responseStreamId,
          triggerMessageId: claim.sourceMessageId,
          personaName: bot?.name ?? "",
          parent: parentActivityTarget(authority.target),
        })
        const recorded: RecordStepResult[] = []
        for (const frame of params.steps) {
          sink.pendingClientStepId = frame.clientStepId
          sink.pendingPhase = frame.phase
          sink.pendingDurationMs = frame.durationMs
          for (const event of botInvocationStepEvents({
            stepType: frame.stepType,
            content: sanitizeInvocationStepContent(frame.content),
          })) {
            await projector.handle(event)
          }
          const step = sink.lastStep
          if (!step) throw new HttpError("Failed to record step", { status: 500, code: "INTERNAL_ERROR" })
          recorded.push({ stepId: step.id, stepNumber: step.stepNumber })
        }
        const persistedRuntimeSessionId =
          typeof runtimePresence?.capabilities.runtimeSessionId === "string"
            ? runtimePresence.capabilities.runtimeSessionId
            : undefined
        return {
          result: { invocationId: claim.id, sessionId: claim.id, steps: recorded },
          runtimeKind: runtimePresence?.runtimeKind ?? BotRuntimeKinds.PI_LOCAL,
          runtimeSessionId: claim.targetRuntimeSessionId ?? persistedRuntimeSessionId,
        }
      })
    } catch (error) {
      await terminalizeTraceDenial({ ...params, error })
      throw error
    }
    await touchPresence({
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeKind: result.runtimeKind,
      instanceId: params.instanceId,
      runtimeSessionId: result.runtimeSessionId,
      status: "busy",
      acceptingInvocations: false,
      statusText: params.statusText,
    })
    return result.result
  }

  async function recordSealedSteps(params: RecordSealedStepsParams): Promise<RecordSealedStepsResult> {
    try {
      return await withTransaction(pool, async (tx) => {
        const callbackParams = {
          workspaceId: params.workspaceId,
          botId: params.botId,
          invocationId: params.invocationId,
          claimToken: params.callbackToken,
        }
        const snapshot = await botRuntimeService.findInvocationForCallback(tx, callbackParams)
        if (!snapshot || snapshot.status !== "claimed") {
          throw invocationClaimNotFound()
        }
        const ctx = await authorizeSealedCallback(tx, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          invocationId: params.invocationId,
          callbackToken: params.callbackToken,
        })
        if (ctx.session.streamId !== snapshot.responseStreamId) {
          throw invocationClaimNotFound()
        }
        await assertStreamWritable(tx, {
          workspaceId: params.workspaceId,
          streamId: snapshot.responseStreamId,
          principal: { kind: "bot", botId: params.botId },
        })
        const claim = await botRuntimeService.findActiveClaimForUpdateByToken(tx, callbackParams)
        if (!claim || claim.responseStreamId !== snapshot.responseStreamId) {
          throw invocationClaimNotFound()
        }
        const recorded: RecordStepResult[] = []
        for (const frame of params.steps) {
          const step = await finalizeSealedStep({ pool: tx, io }, ctx, frame)
          recorded.push({ stepId: step.id, stepNumber: step.stepNumber })
        }
        await AgentSessionRepository.updateHeartbeat(tx, params.workspaceId, ctx.session.id)
        return { invocationId: ctx.session.id, sessionId: ctx.session.id, steps: recorded }
      })
    } catch (error) {
      await terminalizeTraceDenial({
        workspaceId: params.workspaceId,
        botId: params.botId,
        invocationId: params.invocationId,
        claimToken: params.callbackToken,
        error,
      })
      throw error
    }
  }

  return { applyPresence, touchPresence, renewClaim, recordSteps, recordSealedSteps }
}
