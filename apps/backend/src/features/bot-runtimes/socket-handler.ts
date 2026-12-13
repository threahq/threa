import type { Server } from "socket.io"
import { z } from "zod"
import {
  AGENT_STEP_TYPES,
  BOT_INVOCATION_CAPABILITIES,
  BOT_RUNTIME_KINDS,
  BOT_RUNTIME_STATUSES,
  PHASED_STEP_TYPES,
  STEP_FRAME_PHASES,
} from "@threahq/types"
import { HttpError, withWorkspaceScope } from "@threahq/backend-common"
import type { BotRuntimeService } from "./service"
import type { BotInvocation, BotInvocationCancellation, BotRuntimeSessionLink, StreamActiveActor } from "./repository"
import type { BotRuntimeWriteOps } from "./runtime-write-ops"
import type { BotApiKeyService } from "../public-api"
import type { AccessLogService, AuditSubjectRef } from "../access-log"
import {
  botE2eKeyringFields,
  botIdentityKeyFields,
  bothOrNeitherBotIdentityKey,
  botRuntimeManifestSchema,
} from "../../lib/schemas"
import { socketConnectionId } from "../../lib/id"
import { socketHandshakeIp } from "../../lib/socket-ip"
import { createBotSocketAuthMiddleware, readSocketToken, type BotSocketData } from "./socket-auth"
import { BotSocketRegistry } from "./bot-socket-registry"
import { logger } from "../../lib/logger"

const instanceIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "instanceId must be 1-64 chars of [A-Za-z0-9_-]")
const runtimeSessionIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "runtimeSessionId must be 1-64 chars of [A-Za-z0-9_-]")

export const helloSchema = z
  .object({
    instanceId: instanceIdSchema,
    runtimeKind: z.enum(BOT_RUNTIME_KINDS),
    runtimeSessionId: runtimeSessionIdSchema.optional(),
    displayName: z.string().max(256).optional().nullable(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
    supportedCapabilities: z.array(z.enum(BOT_INVOCATION_CAPABILITIES)).min(1),
    manifest: botRuntimeManifestSchema.nullable().optional(),
    sinceCursor: z.iso.datetime({ offset: true }).optional(),
    status: z.enum(BOT_RUNTIME_STATUSES).optional(),
    acceptingInvocations: z.boolean().optional(),
    ...botIdentityKeyFields,
    ...botE2eKeyringFields,
  })
  .refine(bothOrNeitherBotIdentityKey, {
    message: "publicKey and publicKeyId must be provided together",
    path: ["publicKey"],
  })

const invocationIdSchema = z.string().min(1).max(64)
const claimTokenSchema = z.string().min(1).max(256)
const claimTtlSecondsSchema = z.number().int().min(15).max(300).optional().default(60)
const statusTextSchema = z.string().max(200).optional()

export const presenceUpdateSchema = z
  .object({
    runtimeKind: z.enum(BOT_RUNTIME_KINDS),
    instanceId: instanceIdSchema,
    runtimeSessionId: runtimeSessionIdSchema.optional(),
    displayName: z.string().max(100).optional().nullable(),
    status: z.enum(BOT_RUNTIME_STATUSES),
    acceptingInvocations: z.boolean(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
    manifest: botRuntimeManifestSchema.nullable().optional(),
    statusText: statusTextSchema,
    ...botIdentityKeyFields,
    ...botE2eKeyringFields,
  })
  .refine(bothOrNeitherBotIdentityKey, {
    message: "publicKey and publicKeyId must be provided together",
    path: ["publicKey"],
  })

export const invocationRenewSchema = z.object({
  invocationId: invocationIdSchema,
  instanceId: instanceIdSchema,
  claimToken: claimTokenSchema,
  claimTtlSeconds: claimTtlSecondsSchema,
  knownSourceRevision: z.number().int().min(0).optional(),
  restartRequiredRevision: z.number().int().min(0).optional(),
})

export const invocationStepFrameSchema = z
  .object({
    stepType: z.enum(AGENT_STEP_TYPES),
    content: z.string().min(1).max(10_000),
    clientStepId: z.string().min(1).max(128).optional(),
    phase: z.enum(STEP_FRAME_PHASES).optional(),
    durationMs: z.number().int().min(0).optional(),
  })
  .refine(
    (frame) => (frame.phase === undefined && frame.durationMs === undefined) || frame.clientStepId !== undefined,
    {
      message: "phase and durationMs require clientStepId",
      path: ["clientStepId"],
    }
  )
  .refine((frame) => frame.phase === undefined || (PHASED_STEP_TYPES as readonly string[]).includes(frame.stepType), {
    message: "Only tool steps may carry a phase",
    path: ["phase"],
  })
const invocationStepsSchema = z.object({
  invocationId: invocationIdSchema,
  instanceId: instanceIdSchema,
  claimToken: claimTokenSchema,
  steps: z.array(invocationStepFrameSchema).min(1).max(50),
  statusText: statusTextSchema,
})

export const sealedStepFrameSchema = z.object({
  stepId: z.string().min(1).max(128),
  stepType: z.enum(AGENT_STEP_TYPES),
  messageId: z.string().min(1).max(128).optional(),
  ciphertext: z.base64().min(1),
  envelope: z.object({
    v: z.number(),
    keyGeneration: z.number().int().min(0),
    iv: z.base64().min(1),
    aad: z.base64().min(1),
  }),
  durationMs: z.number().int().min(0).optional(),
})
const invocationSealedStepsSchema = z.object({
  invocationId: invocationIdSchema,
  callbackToken: z.string().min(1).max(256),
  steps: z.array(sealedStepFrameSchema).min(1).max(50),
})

export type BotWriteAck = { ok: true; data?: Record<string, unknown> } | { ok: false; code: string; message: string }
export type BotSupervisorSubscribeResponse = { ok: true } | { ok: false; error: string }

interface BotSocketHandlerDeps {
  io: Server
  botRuntimeService: BotRuntimeService
  botRuntimeWriteOps: BotRuntimeWriteOps
  botApiKeyService: BotApiKeyService
  botSocketRegistry: BotSocketRegistry
  accessLogService: AccessLogService
  keyRevalidationIntervalMs?: number
}

interface JoinedRoomState {
  instanceId: string
  runtimeKind: string
  runtimeSessionId: string | null
}

export function attachBotNamespace(deps: BotSocketHandlerDeps): void {
  const { io, botRuntimeService, botRuntimeWriteOps, botApiKeyService, botSocketRegistry, accessLogService } = deps
  const keyRevalidationIntervalMs = deps.keyRevalidationIntervalMs ?? 60_000
  const namespace = io.of("/bot")

  namespace.use(createBotSocketAuthMiddleware(botApiKeyService))

  namespace.on("connection", (socket) => {
    const auth = socket.data.bot as BotSocketData | undefined
    if (!auth) {
      socket.disconnect(true)
      return
    }
    const { workspaceId, botId } = auth
    socket.use((_packet, next) => withWorkspaceScope(workspaceId, next))

    const ip = socketHandshakeIp(socket.handshake)
    const userAgent = socket.handshake.headers["user-agent"] ?? null
    const sconnId = socketConnectionId()
    const auditSubscriptions: AuditSubjectRef[][] = []
    const recordBotSubscribe = (subjects: AuditSubjectRef[]): void => {
      auditSubscriptions.push(subjects)
      accessLogService.record({
        workspaceId,
        actorType: "bot",
        actorId: botId,
        authRef: sconnId,
        operation: "socket.subscribe",
        accessKind: "subscribe",
        outcome: "success",
        subjects,
        detail: { keyId: auth.keyId },
        occurredAt: new Date(),
        ip,
        userAgent,
      })
    }

    const recordBotVerb = (params: {
      operation: Parameters<typeof accessLogService.record>[0]["operation"]
      accessKind: "read" | "write"
      outcome: "success" | "denied" | "error"
      subjects: AuditSubjectRef[]
    }): void => {
      accessLogService.record({
        workspaceId,
        actorType: "bot",
        actorId: botId,
        authRef: sconnId,
        operation: params.operation,
        accessKind: params.accessKind,
        outcome: params.outcome,
        subjects: params.subjects,
        detail: { keyId: auth.keyId },
        occurredAt: new Date(),
        ip,
        userAgent,
      })
    }

    const verbOutcome = (err: unknown): "denied" | "error" =>
      err instanceof HttpError && err.status < 500 ? "denied" : "error"

    socket.join(`bot:${workspaceId}`)
    recordBotSubscribe([{ type: "workspace", id: workspaceId }])

    let joined: JoinedRoomState | null = null
    let helloInFlight = false
    let supervisorJoined = false

    const token = readSocketToken(socket)
    const revalidationTimer: ReturnType<typeof setInterval> | null = token
      ? setInterval(async () => {
          try {
            const stillValid = await botApiKeyService.validateKey(token)
            if (!stillValid) {
              logger.info({ workspaceId, botId, keyId: auth.keyId }, "bot socket key revoked, disconnecting")
              socket.disconnect(true)
            }
          } catch (err) {
            logger.warn({ err, workspaceId, botId, keyId: auth.keyId }, "bot socket key revalidate failed")
            socket.disconnect(true)
          }
        }, keyRevalidationIntervalMs)
      : null

    socket.on("bot:supervisor:subscribe", (ack?: (response: BotSupervisorSubscribeResponse) => void): void => {
      if (joined || helloInFlight) {
        ack?.({ ok: false, error: "runtime connections cannot become supervisors" })
        return
      }
      if (!supervisorJoined) {
        socket.join(`bot:${workspaceId}:bot:${botId}:supervisor`)
        supervisorJoined = true
      }
      ack?.({ ok: true })
    })

    socket.on("bot:hello", async (payload: unknown, ack?: (response: BotHelloResponse) => void): Promise<void> => {
      const parsed = helloSchema.safeParse(payload)
      if (!parsed.success) {
        const errorResponse: BotHelloResponse = {
          ok: false,
          error: "Invalid bot:hello payload",
          details: z.flattenError(parsed.error).fieldErrors,
        }
        ack?.(errorResponse)
        return
      }

      if (supervisorJoined) {
        ack?.({ ok: false, error: "supervisor connections cannot register a runtime" })
        return
      }

      if (joined || helloInFlight) {
        ack?.({ ok: false, error: "bot:hello already received on this connection" })
        return
      }
      helloInFlight = true

      const data = parsed.data
      const runtimeSessionId = data.runtimeSessionId ?? null
      const botRoom = `bot:${workspaceId}:bot:${botId}`
      const instanceRoom = `bot:${workspaceId}:bot:${botId}:instance:${data.instanceId}`
      const sessionRoom = runtimeSessionId ? `bot:${workspaceId}:bot:${botId}:session:${runtimeSessionId}` : null

      try {
        await botRuntimeService.upsertPresenceFromBotKey({
          workspaceId,
          botId,
          runtimeKind: data.runtimeKind,
          instanceId: data.instanceId,
          displayName: data.displayName ?? null,
          status: data.status ?? "available",
          acceptingInvocations: data.acceptingInvocations ?? true,
          capabilities: {
            ...(data.capabilities ?? {}),
            ...(runtimeSessionId ? { runtimeSessionId } : {}),
          },
          manifest: data.manifest ?? null,
          publicKey: data.publicKey,
          publicKeyId: data.publicKeyId,
          e2eKeys: data.e2eKeys,
        })

        socket.join(botRoom)
        socket.join(instanceRoom)
        if (sessionRoom) socket.join(sessionRoom)

        const bootstrap = await botRuntimeService.getBootstrapForRuntime({
          workspaceId,
          botId,
          instanceId: data.instanceId,
          runtimeSessionId,
          supportedCapabilities: data.supportedCapabilities,
          sinceCursor: data.sinceCursor ? new Date(data.sinceCursor) : null,
        })

        botSocketRegistry.register({ workspaceId, botId, instanceId: data.instanceId }, socket)
        joined = {
          instanceId: data.instanceId,
          runtimeKind: data.runtimeKind,
          runtimeSessionId,
        }
        recordBotSubscribe([{ type: "bot", id: botId }])

        const response: BotHelloResponse = {
          ok: true,
          botId,
          serverGeneratedAt: bootstrap.serverGeneratedAt.toISOString(),
          availableInvocations: bootstrap.available.map(serializeInvocation),
          ownedClaims: bootstrap.ownedClaims.map(serializeInvocation),
          recentCancellations: bootstrap.recentCancellations,
          activeActorByStream: bootstrap.activeActorByStream.map(serializeActiveActor),
          activeSessionLinks: bootstrap.activeSessionLinks.map(serializeSessionLink),
          e2eGrantedStreamIds: bootstrap.e2eGrantedStreamIds,
        }
        recordBotVerb({
          operation: "bot.hello_bootstrap",
          accessKind: "read",
          outcome: "success",
          subjects: [...bootstrap.available, ...bootstrap.ownedClaims].map((inv) => ({
            type: "bot_invocation",
            id: inv.id,
          })),
        })
        ack?.(response)
      } catch (err) {
        socket.leave(botRoom)
        socket.leave(instanceRoom)
        if (sessionRoom) socket.leave(sessionRoom)
        helloInFlight = false
        logger.error({ err, workspaceId, botId, instanceId: data.instanceId }, "bot:hello bootstrap failed")
        ack?.({ ok: false, error: "Internal error during bootstrap" })
      }
    })

    const rejectSupervisorWrite = (ack?: (response: BotWriteAck) => void): boolean => {
      if (!supervisorJoined) return false
      ack?.({ ok: false, code: "FORBIDDEN", message: "Supervisor connections are read-only" })
      return true
    }

    socket.on("bot:presence:update", async (payload: unknown, ack?: (response: BotWriteAck) => void): Promise<void> => {
      if (rejectSupervisorWrite(ack)) return
      const parsed = presenceUpdateSchema.safeParse(payload)
      if (!parsed.success) {
        ack?.({ ok: false, code: "INVALID_PAYLOAD", message: "Invalid bot:presence:update payload" })
        return
      }
      const data = parsed.data
      try {
        await botRuntimeWriteOps.applyPresence({
          workspaceId,
          botId,
          runtimeKind: data.runtimeKind,
          instanceId: data.instanceId,
          runtimeSessionId: data.runtimeSessionId,
          displayName: data.displayName,
          status: data.status,
          acceptingInvocations: data.acceptingInvocations,
          capabilities: data.capabilities,
          manifest: data.manifest ?? null,
          statusText: data.statusText,
          publicKey: data.publicKey,
          publicKeyId: data.publicKeyId,
          e2eKeys: data.e2eKeys,
        })
        ack?.({ ok: true })
      } catch (err) {
        recordBotVerb({
          operation: "bot.presence_update",
          accessKind: "write",
          outcome: verbOutcome(err),
          subjects: [{ type: "bot", id: botId }],
        })
        ack?.(toWriteErrorAck(err, { workspaceId, botId, event: "bot:presence:update" }))
      }
    })

    socket.on(
      "bot:invocation:renew",
      async (payload: unknown, ack?: (response: BotWriteAck) => void): Promise<void> => {
        if (rejectSupervisorWrite(ack)) return
        const parsed = invocationRenewSchema.safeParse(payload)
        if (!parsed.success) {
          ack?.({ ok: false, code: "INVALID_PAYLOAD", message: "Invalid bot:invocation:renew payload" })
          return
        }
        const data = parsed.data
        try {
          const renewed = await botRuntimeWriteOps.renewClaim({
            workspaceId,
            botId,
            invocationId: data.invocationId,
            instanceId: data.instanceId,
            claimToken: data.claimToken,
            claimTtlSeconds: data.claimTtlSeconds,
            knownSourceRevision: data.knownSourceRevision,
            restartRequiredRevision: data.restartRequiredRevision,
          })
          ack?.({ ok: true, data: { ...renewed } })
        } catch (err) {
          recordBotVerb({
            operation: "bot.invocation_renew",
            accessKind: "write",
            outcome: verbOutcome(err),
            subjects: [{ type: "bot_invocation", id: data.invocationId }],
          })
          ack?.(toWriteErrorAck(err, { workspaceId, botId, event: "bot:invocation:renew" }))
        }
      }
    )

    socket.on(
      "bot:invocation:steps",
      async (payload: unknown, ack?: (response: BotWriteAck) => void): Promise<void> => {
        if (rejectSupervisorWrite(ack)) return
        const parsed = invocationStepsSchema.safeParse(payload)
        if (!parsed.success) {
          ack?.({ ok: false, code: "INVALID_PAYLOAD", message: "Invalid bot:invocation:steps payload" })
          return
        }
        const data = parsed.data
        try {
          const result = await botRuntimeWriteOps.recordSteps({
            workspaceId,
            botId,
            invocationId: data.invocationId,
            instanceId: data.instanceId,
            claimToken: data.claimToken,
            steps: data.steps,
            statusText: data.statusText,
          })
          ack?.({
            ok: true,
            data: { invocationId: result.invocationId, sessionId: result.sessionId, steps: result.steps },
          })
        } catch (err) {
          recordBotVerb({
            operation: "bot.invocation_steps",
            accessKind: "write",
            outcome: verbOutcome(err),
            subjects: [{ type: "bot_invocation", id: data.invocationId }],
          })
          ack?.(toWriteErrorAck(err, { workspaceId, botId, event: "bot:invocation:steps" }))
        }
      }
    )

    socket.on(
      "bot:invocation:sealed-steps",
      async (payload: unknown, ack?: (response: BotWriteAck) => void): Promise<void> => {
        if (rejectSupervisorWrite(ack)) return
        const parsed = invocationSealedStepsSchema.safeParse(payload)
        if (!parsed.success) {
          ack?.({ ok: false, code: "INVALID_PAYLOAD", message: "Invalid bot:invocation:sealed-steps payload" })
          return
        }
        const data = parsed.data
        try {
          const result = await botRuntimeWriteOps.recordSealedSteps({
            workspaceId,
            botId,
            invocationId: data.invocationId,
            callbackToken: data.callbackToken,
            steps: data.steps,
          })
          ack?.({
            ok: true,
            data: { invocationId: result.invocationId, sessionId: result.sessionId, steps: result.steps },
          })
        } catch (err) {
          recordBotVerb({
            operation: "bot.invocation_sealed_steps",
            accessKind: "write",
            outcome: verbOutcome(err),
            subjects: [{ type: "bot_invocation", id: data.invocationId }],
          })
          ack?.(toWriteErrorAck(err, { workspaceId, botId, event: "bot:invocation:sealed-steps" }))
        }
      }
    )

    socket.on("disconnect", () => {
      if (revalidationTimer) clearInterval(revalidationTimer)
      if (joined) {
        botSocketRegistry.unregister({ workspaceId, botId, instanceId: joined.instanceId }, socket)
      }
      const leftAt = new Date()
      for (const subjects of auditSubscriptions) {
        accessLogService.record({
          workspaceId,
          actorType: "bot",
          actorId: botId,
          authRef: sconnId,
          operation: "socket.unsubscribe",
          accessKind: "unsubscribe",
          outcome: "success",
          subjects,
          detail: { keyId: auth.keyId },
          occurredAt: leftAt,
          ip,
          userAgent,
        })
      }
      auditSubscriptions.length = 0
    })
  })
}

function toWriteErrorAck(
  err: unknown,
  ctx: { workspaceId: string; botId: string; event: string }
): { ok: false; code: string; message: string } {
  if (err instanceof HttpError) {
    return { ok: false, code: err.code ?? "ERROR", message: err.message }
  }
  logger.error({ err, ...ctx }, "bot socket write event failed")
  return { ok: false, code: "INTERNAL_ERROR", message: "Internal error" }
}

export interface SerializedBotInvocation {
  id: string
  workspaceId: string
  rootStreamId: string
  activeStreamId: string
  sourceMessageId: string | null
  responseStreamId: string
  actorType: "bot"
  actorId: string
  trigger: string
  requiredCapability: string
  promptMarkdown: string
  sourceRevision: number
  claimedSourceRevision: number | null
  claimedInputUpdateMode: string | null
  authorUserId: string
  mentionedActorSlugs: string[]
  targetInstanceId: string | null
  targetRuntimeSessionId: string | null
  metadata: Record<string, unknown>
  status: string
  claimExpiresAt: string | null
  attempts: number
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export interface SerializedStreamActiveActor {
  rootStreamId: string
  actorType: "persona" | "bot"
  actorId: string
  updatedAt: string
}

export interface SerializedBotSessionLink {
  rootStreamId: string
  activeStreamId: string
  runtimeSessionId: string
  status: string
  lastSeenAt: string | null
}

export type BotHelloResponse =
  | {
      ok: true
      botId: string
      serverGeneratedAt: string
      availableInvocations: SerializedBotInvocation[]
      ownedClaims: SerializedBotInvocation[]
      recentCancellations: BotInvocationCancellation[]
      activeActorByStream: SerializedStreamActiveActor[]
      activeSessionLinks: SerializedBotSessionLink[]
      e2eGrantedStreamIds: string[]
    }
  | {
      ok: false
      error: string
      details?: Record<string, unknown>
    }

function serializeActiveActor(a: StreamActiveActor): SerializedStreamActiveActor {
  return {
    rootStreamId: a.rootStreamId,
    actorType: a.actorType,
    actorId: a.actorId,
    updatedAt: a.updatedAt.toISOString(),
  }
}

function serializeSessionLink(link: BotRuntimeSessionLink): SerializedBotSessionLink {
  return {
    rootStreamId: link.rootStreamId,
    activeStreamId: link.activeStreamId,
    runtimeSessionId: link.runtimeSessionId,
    status: link.status,
    lastSeenAt: link.lastSeenAt?.toISOString() ?? null,
  }
}

function serializeInvocation(inv: BotInvocation): SerializedBotInvocation {
  return {
    id: inv.id,
    workspaceId: inv.workspaceId,
    rootStreamId: inv.rootStreamId,
    activeStreamId: inv.activeStreamId,
    sourceMessageId: inv.sourceMessageId,
    responseStreamId: inv.responseStreamId,
    actorType: inv.actorType,
    actorId: inv.actorId,
    trigger: inv.trigger,
    requiredCapability: inv.requiredCapability,
    promptMarkdown: inv.promptMarkdown,
    sourceRevision: inv.sourceMessageRevision,
    claimedSourceRevision: inv.claimedSourceMessageRevision,
    claimedInputUpdateMode: inv.claimedInputUpdateMode,
    authorUserId: inv.authorUserId,
    mentionedActorSlugs: inv.mentionedActorSlugs,
    targetInstanceId: inv.targetInstanceId,
    targetRuntimeSessionId: inv.targetRuntimeSessionId,
    metadata: inv.metadata,
    status: inv.status,
    claimExpiresAt: inv.claimExpiresAt?.toISOString() ?? null,
    attempts: inv.attempts,
    errorMessage: inv.errorMessage,
    createdAt: inv.createdAt.toISOString(),
    updatedAt: inv.updatedAt.toISOString(),
    completedAt: inv.completedAt?.toISOString() ?? null,
  }
}
