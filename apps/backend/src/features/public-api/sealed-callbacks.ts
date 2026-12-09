import type { Pool, PoolClient } from "pg"
import type { Server } from "socket.io"
import { HttpError } from "@threahq/backend-common"
import type { AgentStepType } from "@threahq/types"
import { withTransaction } from "../../db"
import {
  AgentSessionRepository,
  assertReplyKeyGeneration,
  assertSessionRunning,
  assertSessionRunningOrCompleted,
  assertSessionRunningOrFailed,
  assertSessionRunningOrCompletedOrFailed,
  parentActivityTarget,
  verifyCallbackToken,
  type AgentSession,
  type AgentSessionStep,
} from "../agents"
import { StreamRepository, type Stream } from "../streams"
import { BotRepository, type Bot } from "./bot-repository"
import { serializeTraceStep } from "./trace-steps"

export interface SealedCallbackContext {
  session: AgentSession
  stream: Stream
  bot: Bot
  callbackToken: string
}

export async function authorizeSealedCallback(
  pool: Pool | PoolClient,
  params: { workspaceId: string; botId: string; invocationId: string; callbackToken: string | undefined },
  opts: { acceptCompletedSession?: boolean; acceptFailedSession?: boolean } = {}
): Promise<SealedCallbackContext> {
  const session = await AgentSessionRepository.findById(pool, params.workspaceId, params.invocationId)
  if (opts.acceptCompletedSession && opts.acceptFailedSession) assertSessionRunningOrCompletedOrFailed(session)
  else if (opts.acceptCompletedSession) assertSessionRunningOrCompleted(session)
  else if (opts.acceptFailedSession) assertSessionRunningOrFailed(session)
  else assertSessionRunning(session)
  verifyCallbackToken(session, params.callbackToken)
  const stream = await StreamRepository.findById(pool, params.workspaceId, session.streamId)
  if (!stream) {
    throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })
  }
  const bot = await BotRepository.findById(pool, params.workspaceId, params.botId)
  if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
  if (session.personaId !== bot.id) {
    throw new HttpError("Session does not belong to this bot", { status: 403, code: "FORBIDDEN" })
  }
  return { session, stream, bot, callbackToken: params.callbackToken! }
}

export function emitBotSealedProgress(
  io: Server,
  ctx: Pick<SealedCallbackContext, "stream" | "session" | "bot">,
  step: AgentSessionStep
): void {
  const parent = parentActivityTarget(ctx.stream)
  let target = io.to(`ws:${ctx.stream.workspaceId}:stream:${ctx.session.streamId}`)
  if (parent) target = target.to(`ws:${ctx.stream.workspaceId}:stream:${parent.parentStreamId}`)
  target.emit("agent_session:progress", {
    workspaceId: ctx.stream.workspaceId,
    streamId: ctx.session.streamId,
    sessionId: ctx.session.id,
    triggerMessageId: ctx.session.triggerMessageId,
    personaName: ctx.bot.name,
    stepCount: step.stepNumber,
    messageCount: 0,
    currentStepType: step.stepType,
    threadStreamId: parent ? ctx.session.streamId : undefined,
    parentMessageId: parent?.parentMessageId,
  })
}

export interface SealedStepFinalizeFrame {
  stepId: string
  stepType: AgentStepType
  messageId?: string
  ciphertext: string
  envelope: { v: number; keyGeneration: number; iv: string; aad: string }
  durationMs?: number
}

export async function finalizeSealedStep(
  deps: { pool: Pool | PoolClient; io: Server },
  ctx: SealedCallbackContext,
  frame: SealedStepFinalizeFrame
): Promise<AgentSessionStep> {
  const { pool, io } = deps
  const { session } = ctx
  assertReplyKeyGeneration(session, frame.envelope)

  const completedAt = new Date()
  let persisted = await AgentSessionRepository.updateStep(pool, session.workspaceId, frame.stepId, {
    sessionId: session.id,
    contentCiphertext: frame.ciphertext,
    contentEnvelope: frame.envelope,
    messageId: frame.messageId,
    completedAt,
  })

  if (!persisted) {
    const startedAt = new Date(completedAt.getTime() - (frame.durationMs ?? 0))
    persisted = await withTransaction(pool, async (tx) => {
      const created = await AgentSessionRepository.appendStep(tx, session.workspaceId, {
        id: frame.stepId,
        sessionId: session.id,
        stepType: frame.stepType,
        messageId: frame.messageId,
        contentCiphertext: frame.ciphertext,
        contentEnvelope: frame.envelope,
        startedAt,
        completedAt,
      })
      await AgentSessionRepository.updateCurrentStepType(tx, session.workspaceId, session.id, frame.stepType)
      return created
    })
    emitBotSealedProgress(io, ctx, persisted)
  }

  io.to(`ws:${ctx.stream.workspaceId}:agent_session:${session.id}`).emit("agent_session:step:completed", {
    sessionId: session.id,
    step: serializeTraceStep(persisted),
  })

  return persisted
}
