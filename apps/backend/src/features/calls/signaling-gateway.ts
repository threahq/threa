import type { Server } from "socket.io"
import { z } from "zod"
import { withWorkspaceScope, workspaceIdOf, type AuthService, type SessionCookies } from "@threahq/backend-common"
import { p2pPublicationSchema, p2pSignalSchema } from "@threahq/types"
import type { Pool } from "pg"
import { createSocketAuthMiddleware } from "../../lib/socket-auth"
import { logger } from "../../lib/logger"
import { HttpError } from "../../lib/errors"
import { CALLS_NAMESPACE, callRoom } from "../../lib/call-routing"
import { createTokenBucket } from "../../lib/token-bucket"
import { UserRepository } from "../workspaces"
import { checkCallAccess } from "./access"
import type { CallService, CallRosterSnapshot } from "./service"
import {
  ENDPOINT_LEASE_TTL_MS,
  CALL_SOCKET_RATE_BURST,
  CALL_SOCKET_RATE_REFILL_PER_SEC,
  CALL_P2P_SIGNAL_RATE_BURST,
  CALL_P2P_SIGNAL_RATE_REFILL_PER_SEC,
} from "./config"

export function endpointRoom(callId: string, endpointId: string): string {
  return `call:${callId}:ep:${endpointId}`
}

export function endpointIncarnationRoom(callId: string, endpointId: string, mediaIncarnation: string): string {
  return `call:${callId}:ep:${endpointId}:inc:${mediaIncarnation}`
}

export function broadcastRoster(io: Server, callId: string, snapshot: CallRosterSnapshot): void {
  io.of(CALLS_NAMESPACE)
    .to(callRoom(callId))
    .emit("call:roster", {
      callId,
      rosterVersion: snapshot.rosterVersion,
      roster: snapshot.roster,
      mediaTransport: snapshot.mediaTransport,
      transportGeneration: snapshot.transportGeneration,
      transfer: snapshot.transfer ?? null,
    })
}

export function notifyEndpointTakenOver(io: Server, callId: string, endpointId: string): void {
  io.of(CALLS_NAMESPACE).to(endpointRoom(callId, endpointId)).emit("call:endpoint:closed", {
    callId,
    endpointId,
    reason: "taken_over",
  })
}

const joinSchema = z.object({
  workspaceId: z.string().min(1),
  callId: z.string().min(1),
  mediaIncarnation: z.string().min(1).max(128),
  takeover: z.boolean().optional(),
  transportCapability: z.literal("p2p-v1").optional(),
  transferCapability: z.literal("transport-transfer-v1").optional(),
})

const stateSchema = z.object({
  muted: z.boolean().optional(),
  cameraOn: z.boolean().optional(),
})

interface Dependencies {
  authService: AuthService
  sessionCookies: SessionCookies
  callService: CallService
  pool: Pool
  cloudflareEnabled: boolean
}

interface SocketBinding {
  workspaceId: string
  callId: string
  userId: string
  participantId: string
  endpointId: string
  epoch: number
  connectionSeq: number
  mediaIncarnation: string
  transportGeneration: number
}

type Ack = (result: { ok: boolean; error?: string; code?: string; data?: unknown }) => void

export function registerCallGateway(io: Server, deps: Dependencies) {
  const { authService, sessionCookies, callService, pool, cloudflareEnabled } = deps
  const namespace = io.of(CALLS_NAMESPACE)

  namespace.use(createSocketAuthMiddleware({ authService, sessionCookies }))

  namespace.on("connection", (socket) => {
    const workosUserId = socket.data.workosUserId as string
    let binding: SocketBinding | null = null
    let publicationQueue = Promise.resolve()
    const controlBucket = createTokenBucket(CALL_SOCKET_RATE_BURST, CALL_SOCKET_RATE_REFILL_PER_SEC)
    const signalBucket = createTokenBucket(CALL_P2P_SIGNAL_RATE_BURST, CALL_P2P_SIGNAL_RATE_REFILL_PER_SEC)
    socket.use(([, payload], next) => {
      const workspaceId = workspaceIdOf(payload) ?? binding?.workspaceId
      if (workspaceId) withWorkspaceScope(workspaceId, next)
      else next()
    })

    const rateLimited = (ack?: Ack, bucket = controlBucket): boolean => {
      if (bucket.take()) return false
      ack?.({ ok: false, error: "Too many call events", code: "CALL_RATE_LIMITED" })
      return true
    }

    const leaveCallRooms = async (bound: SocketBinding): Promise<void> => {
      await socket.leave(callRoom(bound.callId))
      await socket.leave(endpointRoom(bound.callId, bound.endpointId))
      await socket.leave(endpointIncarnationRoom(bound.callId, bound.endpointId, bound.mediaIncarnation))
    }

    socket.on("call:join", async (payload: unknown, ack?: Ack) => {
      if (rateLimited(ack)) return
      if (!cloudflareEnabled) {
        ack?.({ ok: false, error: "Calls media is not configured", code: "CALLS_UNAVAILABLE" })
        return
      }
      const parsed = joinSchema.safeParse(payload)
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid call:join payload", code: "VALIDATION_ERROR" })
        return
      }
      const { workspaceId, callId, mediaIncarnation, takeover, transportCapability, transferCapability } = parsed.data
      try {
        const user = await UserRepository.findByWorkosUserIdInWorkspace(pool, workspaceId, workosUserId)
        if (!user) {
          ack?.({ ok: false, error: "No workspace access", code: "CALL_NOT_PARTICIPANT" })
          return
        }
        const result = await callService.joinCall({
          workspaceId,
          callId,
          userId: user.id,
          takeover,
          mediaIncarnation,
          transportCapability,
          transferCapability,
        })

        if (binding) {
          const prior = binding
          await socket.leave(callRoom(prior.callId))
          await socket.leave(endpointRoom(prior.callId, prior.endpointId))
          await socket.leave(endpointIncarnationRoom(prior.callId, prior.endpointId, prior.mediaIncarnation))
          try {
            await withWorkspaceScope(prior.workspaceId, () =>
              callService.leaveCall({
                workspaceId: prior.workspaceId,
                callId: prior.callId,
                userId: prior.userId,
                endpointId: prior.endpointId,
              })
            )
          } catch (err) {
            logger.warn(
              { err, callId: prior.callId, endpointId: prior.endpointId },
              "call rebind: leaving prior call failed"
            )
          }
        }

        binding = {
          workspaceId,
          callId,
          userId: user.id,
          participantId: result.participant.id,
          endpointId: result.endpoint.id,
          epoch: result.endpoint.epoch,
          connectionSeq: result.endpoint.connectionSeq,
          mediaIncarnation,
          transportGeneration: result.call.transportGeneration,
        }
        await socket.join(callRoom(callId))
        await socket.join(endpointRoom(callId, result.endpoint.id))
        await socket.join(endpointIncarnationRoom(callId, result.endpoint.id, mediaIncarnation))

        const snapshot = await callService.getRosterSnapshot(workspaceId, callId)
        ack?.({
          ok: true,
          data: {
            endpointId: result.endpoint.id,
            epoch: result.endpoint.epoch,
            rosterVersion: snapshot.rosterVersion,
            roster: snapshot.roster,
            leaseTtlMs: ENDPOINT_LEASE_TTL_MS,
            mediaTransport: snapshot.mediaTransport,
            transportGeneration: snapshot.transportGeneration,
          },
        })
        broadcastRoster(io, callId, snapshot)
        if (result.supersededEndpointId) notifyEndpointTakenOver(io, callId, result.supersededEndpointId)
      } catch (err) {
        respondError(err, ack, "call:join", { workspaceId, callId })
      }
    })

    socket.on("call:leave", async (_payload: unknown, ack?: Ack) => {
      if (rateLimited(ack)) return
      if (!binding) {
        ack?.({ ok: false, error: "Not joined", code: "CALL_NOT_JOINED" })
        return
      }
      const bound = binding
      try {
        await callService.leaveCall({
          workspaceId: bound.workspaceId,
          callId: bound.callId,
          userId: bound.userId,
          endpointId: bound.endpointId,
        })
        await socket.leave(callRoom(bound.callId))
        await socket.leave(endpointRoom(bound.callId, bound.endpointId))
        await socket.leave(endpointIncarnationRoom(bound.callId, bound.endpointId, bound.mediaIncarnation))
        binding = null
        const snapshot = await callService.getRosterSnapshot(bound.workspaceId, bound.callId)
        ack?.({ ok: true })
        broadcastRoster(io, bound.callId, snapshot)
      } catch (err) {
        respondError(err, ack, "call:leave", { callId: bound.callId })
      }
    })

    socket.on("call:p2p:signal", async (payload: unknown, ack?: Ack) => {
      if (rateLimited(ack, signalBucket)) return
      if (!binding) {
        ack?.({ ok: false, error: "Not joined", code: "CALL_NOT_JOINED" })
        return
      }
      const parsed = p2pSignalSchema.safeParse(payload)
      if (!parsed.success || parsed.data.callId !== binding.callId) {
        ack?.({ ok: false, error: "Invalid P2P signal", code: "VALIDATION_ERROR" })
        return
      }
      const bound = binding
      try {
        await callService.validateP2pSignal({
          workspaceId: bound.workspaceId,
          callId: bound.callId,
          userId: bound.userId,
          senderEndpointId: bound.endpointId,
          senderEpoch: bound.epoch,
          senderIncarnation: bound.mediaIncarnation,
          senderConnectionSeq: bound.connectionSeq,
          recipientEndpointId: parsed.data.recipientEndpointId,
          recipientEpoch: parsed.data.recipientEpoch,
          recipientMediaIncarnation: parsed.data.recipientMediaIncarnation,
          generation: parsed.data.generation,
        })
        if (binding !== bound) {
          throw new HttpError("P2P signaling socket binding is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
        }
        namespace
          .to(
            endpointIncarnationRoom(
              bound.callId,
              parsed.data.recipientEndpointId,
              parsed.data.recipientMediaIncarnation
            )
          )
          .emit("call:p2p:signal", {
            ...parsed.data,
            senderEndpointId: bound.endpointId,
            senderEpoch: bound.epoch,
            senderMediaIncarnation: bound.mediaIncarnation,
          })
        ack?.({ ok: true })
      } catch (err) {
        respondError(err, ack, "call:p2p:signal", { callId: bound.callId })
      }
    })

    socket.on("call:p2p:publications", async (payload: unknown, ack?: Ack) => {
      if (rateLimited(ack)) return
      if (!binding) {
        ack?.({ ok: false, error: "Not joined", code: "CALL_NOT_JOINED" })
        return
      }
      const parsed = p2pPublicationSchema.safeParse(payload)
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid P2P publications", code: "VALIDATION_ERROR" })
        return
      }
      const bound = binding
      publicationQueue = publicationQueue.then(async () => {
        try {
          const snapshot = await callService.setP2pPublications({
            workspaceId: bound.workspaceId,
            callId: bound.callId,
            userId: bound.userId,
            endpointId: bound.endpointId,
            endpointEpoch: bound.epoch,
            endpointConnectionSeq: bound.connectionSeq,
            mediaIncarnation: bound.mediaIncarnation,
            generation: parsed.data.generation,
            revision: parsed.data.revision,
            publications: parsed.data.publications,
          })
          broadcastRoster(io, bound.callId, snapshot)
          ack?.({ ok: true, data: { rosterVersion: snapshot.rosterVersion } })
        } catch (err) {
          respondError(err, ack, "call:p2p:publications", { callId: bound.callId })
        }
      })
      await publicationQueue
    })

    socket.on("call:state", async (payload: unknown, ack?: Ack) => {
      if (rateLimited(ack)) return
      if (!binding) {
        ack?.({ ok: false, error: "Not joined", code: "CALL_NOT_JOINED" })
        return
      }
      const parsed = stateSchema.safeParse(payload)
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid call:state payload", code: "VALIDATION_ERROR" })
        return
      }
      const bound = binding
      try {
        const snapshot = await callService.setEndpointMediaState({
          workspaceId: bound.workspaceId,
          callId: bound.callId,
          userId: bound.userId,
          endpointId: bound.endpointId,
          mediaIncarnation: bound.mediaIncarnation,
          mediaState: parsed.data,
        })
        ack?.({ ok: true, data: { rosterVersion: snapshot.rosterVersion } })
        broadcastRoster(io, bound.callId, snapshot)
      } catch (err) {
        respondError(err, ack, "call:state", { callId: bound.callId })
      }
    })

    socket.on("call:lease:renew", async (_payload: unknown, ack?: Ack) => {
      if (rateLimited(ack)) return
      if (!binding) {
        ack?.({ ok: false, error: "Not joined", code: "CALL_NOT_JOINED" })
        return
      }
      const bound = binding
      try {
        const access = await checkCallAccess(pool, {
          workspaceId: bound.workspaceId,
          userId: bound.userId,
          callId: bound.callId,
        })
        if (!access) {
          await leaveCallRooms(bound)
          binding = null
          ack?.({ ok: false, error: "Call access revoked", code: "CALL_ACCESS_REVOKED" })
          return
        }
        const endpoint = await callService.renewEndpointLease({
          workspaceId: bound.workspaceId,
          endpointId: bound.endpointId,
          epoch: bound.epoch,
        })
        if (!endpoint) {
          await leaveCallRooms(bound)
          binding = null
          ack?.({ ok: false, error: "Lease superseded", code: "CALL_LEASE_SUPERSEDED" })
          return
        }
        ack?.({ ok: true, data: { leaseExpiresAt: endpoint.leaseExpiresAt.toISOString() } })
      } catch (err) {
        respondError(err, ack, "call:lease:renew", { callId: bound.callId })
      }
    })

    socket.on("disconnect", () => {
      if (!binding) return
      const bound = binding
      binding = null
      withWorkspaceScope(bound.workspaceId, () =>
        callService
          .markEndpointReconnecting({
            workspaceId: bound.workspaceId,
            endpointId: bound.endpointId,
            epoch: bound.epoch,
            connectionSeq: bound.connectionSeq,
          })
          .then((endpoint) => (endpoint ? callService.getRosterSnapshot(bound.workspaceId, bound.callId) : null))
          .then((snapshot) => {
            if (snapshot) broadcastRoster(io, bound.callId, snapshot)
          })
          .catch((err) => {
            logger.warn({ err, callId: bound.callId, endpointId: bound.endpointId }, "call disconnect cleanup failed")
          })
      )
    })
  })
}

function respondError(err: unknown, ack: Ack | undefined, event: string, ctx: Record<string, unknown>): void {
  if (err instanceof HttpError) {
    ack?.({ ok: false, error: err.message, code: err.code })
    return
  }
  logger.error({ err, event, ...ctx }, "Call gateway event failed")
  ack?.({ ok: false, error: "Call event failed", code: "INTERNAL_ERROR" })
}
