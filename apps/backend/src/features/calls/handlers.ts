import {
  callTransferReadyAckSchema,
  callTransferSwitchedAckSchema,
  callTransferRestoredAckSchema,
  requestCallTransportTransferSchema,
} from "@threahq/types"
import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import type { Server } from "socket.io"
import { HttpError } from "../../lib/errors"
import { validateRequest, type RequestValidationError } from "@threahq/backend-common"
import type { FeatureFlagService } from "../feature-flags"
import { checkCallAccess } from "./access"
import type { CallService } from "./service"
import { broadcastRoster, notifyEndpointTakenOver } from "./signaling-gateway"
import { CALL_MODES, PUBLISHED_TRACK_KINDS } from "./config"

const sessionDescriptionSchema = z.object({
  type: z.enum(["offer", "answer"]),
  sdp: z.string().min(1).max(200_000),
})

const mediaIncarnationSchema = z.string().min(1).max(128)

const startSchema = z.object({
  streamId: z.string().min(1),
  mode: z.enum(CALL_MODES),
  mediaIncarnation: mediaIncarnationSchema.optional(),
  expectedCallId: z.string().min(1).optional(),
  takeover: z.boolean().optional(),
  transportCapability: z.literal("p2p-v1").optional(),
  transferCapability: z.literal("transport-transfer-v1").optional(),
})

const transferRequestSchema = requestCallTransportTransferSchema.extend({ endpointId: z.string().min(1) })

const generationSessionSchema = z.object({
  mediaIncarnation: mediaIncarnationSchema,
  generation: z.number().int().positive().optional(),
  sessionId: z.string().min(1).max(128).nullable().optional(),
})

const cfSessionSchema = generationSessionSchema

const renegotiateSchema = generationSessionSchema.extend({
  sdp: sessionDescriptionSchema,
})

const publishSchema = generationSessionSchema.extend({
  sdp: sessionDescriptionSchema,
  tracks: z
    .array(
      z.object({
        kind: z.enum(PUBLISHED_TRACK_KINDS),
        mid: z.string().min(1).max(64),
        trackName: z.string().min(1).max(128),
      })
    )
    .min(1)
    .max(8),
})

const pullSchema = generationSessionSchema.extend({
  tracks: z
    .array(z.object({ sessionId: z.string().min(1).max(128), trackName: z.string().min(1).max(128) }))
    .min(1)
    .max(64),
})

const closeTracksSchema = generationSessionSchema
  .extend({
    mids: z.array(z.string().min(1).max(64)).max(16),
    unpublishKinds: z.array(z.enum(PUBLISHED_TRACK_KINDS)).max(4).optional(),
    sdp: sessionDescriptionSchema.optional(),
    reason: z.string().max(2048).optional(),
  })
  .refine((body) => body.mids.length > 0 || (body.unpublishKinds?.length ?? 0) > 0, {
    message: "mids or unpublishKinds required",
  })

interface Dependencies {
  pool: Pool
  io: Server
  callService: CallService
  featureFlagService: FeatureFlagService
  cloudflareEnabled: boolean
  turnEnabled?: boolean
}

const invalidCallsRequest: RequestValidationError = (error) =>
  new HttpError("Invalid calls request", { status: 400, code: "VALIDATION_ERROR", details: z.flattenError(error) })

export function createCallHandlers({
  pool,
  io,
  callService,
  featureFlagService,
  cloudflareEnabled,
  turnEnabled,
}: Dependencies) {
  function assertAvailable(): void {
    if (!cloudflareEnabled) {
      throw new HttpError("Calls media is not configured", { status: 503, code: "CALLS_UNAVAILABLE" })
    }
  }

  async function assertCallAccess(workspaceId: string, userId: string, callId: string): Promise<void> {
    const access = await checkCallAccess(pool, { workspaceId, userId, callId })
    if (!access) {
      throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
    }
  }

  return {
    async start(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      assertAvailable()
      const body = validateRequest(startSchema, req.body, invalidCallsRequest)

      const result = await callService.startCall({
        workspaceId,
        streamId: body.streamId,
        userId,
        mode: body.mode,
        mediaIncarnation: body.mediaIncarnation,
        expectedCallId: body.expectedCallId,
        takeover: body.takeover,
        transportCapability: body.transportCapability,
        transferCapability: body.transferCapability,
        callsP2pEnabled: (await featureFlagService.getWorkspaceFlag(workspaceId, "callsP2p")) === "on",
        turnConfigured: turnEnabled,
      })
      const snapshot = await callService.getRosterSnapshot(workspaceId, result.call.id)
      if (result.supersededEndpointId) {
        notifyEndpointTakenOver(io, result.call.id, result.supersededEndpointId)
      }

      res.status(result.created ? 201 : 200).json({
        call: result.call,
        created: result.created,
        participant: result.participant,
        endpoint: result.endpoint,
        chatAnchorId: result.chatAnchorId,
        rosterVersion: snapshot.rosterVersion,
        roster: snapshot.roster,
        mediaTransport: snapshot.mediaTransport,
        transportGeneration: snapshot.transportGeneration,
        transfer: snapshot.transfer ?? null,
        policy: snapshot.policy ?? null,
      })
    },

    async leave(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)

      const result = await callService.leaveCallAsUser({ workspaceId, callId, userId })
      res.json({ call: result.call })
    },

    async declineInvitation(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { invitationId } = req.params
      assertAvailable()

      const invitation = await callService.declineInvitation({ workspaceId, invitationId, userId })
      res.json({ invitation })
    },

    async cancelInvitation(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { invitationId } = req.params
      assertAvailable()

      const invitation = await callService.cancelInvitation({ workspaceId, invitationId, userId })
      res.json({ invitation })
    },

    async bootstrap(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)

      const snapshot = await callService.getRosterSnapshot(workspaceId, callId)
      const self = snapshot.roster.find((entry) => entry.userId === userId) ?? null
      res.json({
        callId,
        rosterVersion: snapshot.rosterVersion,
        roster: snapshot.roster,
        self,
        mediaTransport: snapshot.mediaTransport,
        transportGeneration: snapshot.transportGeneration,
        transfer: snapshot.transfer ?? null,
        policy: snapshot.policy ?? null,
      })
    },

    async requestTransportTransfer(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      const body = validateRequest(transferRequestSchema, req.body, invalidCallsRequest)
      const snapshot = await callService.requestTransportTransfer({ workspaceId, callId, userId, ...body })
      broadcastRoster(io, callId, snapshot)
      res.status(202).json(snapshot)
    },

    async acknowledgeTransferReady(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      const body = validateRequest(callTransferReadyAckSchema, req.body, invalidCallsRequest)
      const snapshot = await callService.acknowledgeTransferReady({ workspaceId, callId, userId, ...body })
      broadcastRoster(io, callId, snapshot)
      res.json(snapshot)
    },

    async acknowledgeTransferSwitched(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      const body = validateRequest(callTransferSwitchedAckSchema, req.body, invalidCallsRequest)
      const snapshot = await callService.acknowledgeTransferSwitched({ workspaceId, callId, userId, ...body })
      broadcastRoster(io, callId, snapshot)
      res.json(snapshot)
    },

    async acknowledgeTransferRestored(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId } = req.params
      assertAvailable()
      const body = validateRequest(callTransferRestoredAckSchema, req.body, invalidCallsRequest)
      const snapshot = await callService.acknowledgeTransferRestored({ workspaceId, callId, userId, ...body })
      broadcastRoster(io, callId, snapshot)
      res.json(snapshot)
    },

    async turnCredentials(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      if ((await featureFlagService.getWorkspaceFlag(workspaceId, "callsP2p")) !== "on") {
        throw new HttpError("P2P calls are not enabled", { status: 404, code: "CALL_P2P_UNAVAILABLE" })
      }
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(cfSessionSchema, req.body, invalidCallsRequest)
      const result = await callService.issueTurnCredentials({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
      })
      res.setHeader("Cache-Control", "no-store")
      res.json(result)
    },

    async createCfSession(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(cfSessionSchema, req.body, invalidCallsRequest)

      const result = await callService.createEndpointCfSession({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
        sessionId: body.sessionId,
      })
      res.json(result)
    },

    async renegotiate(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(renegotiateSchema, req.body, invalidCallsRequest)

      const result = await callService.renegotiate({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
        sessionId: body.sessionId,
        sdp: body.sdp,
      })
      res.json(result.cf)
    },

    async publishTracks(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(publishSchema, req.body, invalidCallsRequest)

      const result = await callService.publishTracks({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
        sessionId: body.sessionId,
        sdp: body.sdp,
        tracks: body.tracks,
      })
      broadcastRoster(io, callId, result.snapshot)
      res.json({ ...result.cf, rosterVersion: result.snapshot.rosterVersion })
    },

    async pullTracks(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(pullSchema, req.body, invalidCallsRequest)

      const result = await callService.pullTracks({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
        sessionId: body.sessionId,
        tracks: body.tracks.map((t) => ({
          location: "remote" as const,
          sessionId: t.sessionId,
          trackName: t.trackName,
        })),
      })
      res.json(result.cf)
    },

    async closeTracks(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id
      const { callId, endpointId } = req.params
      assertAvailable()
      await assertCallAccess(workspaceId, userId, callId)
      const body = validateRequest(closeTracksSchema, req.body, invalidCallsRequest)

      const result = await callService.closeTracks({
        workspaceId,
        callId,
        userId,
        endpointId,
        mediaIncarnation: body.mediaIncarnation,
        generation: body.generation,
        sessionId: body.sessionId,
        mids: body.mids,
        unpublishKinds: body.unpublishKinds,
        sdp: body.sdp,
        reason: body.reason,
      })
      if (result.snapshot) broadcastRoster(io, callId, result.snapshot)
      res.json(result.cf ?? { tracks: [] })
    },
  }
}
