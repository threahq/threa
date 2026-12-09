import type { Pool, PoolClient } from "pg"
import {
  StreamTypes,
  ActivityTypes,
  AuthorTypes,
  summarizeSdpMSections,
  type CallStartedEventPayload,
  type CallEndedEventPayload,
  type Visibility,
  type ActiveCall,
  type StreamActiveCall,
  type CallTransportCapability,
  type CallTransferCapability,
  type CallTransportTransfer,
  type CallTransferReadyAck,
  type CallTransferSwitchedAck,
  type CallTransferRestoredAck,
  type CallMediaTransport,
  callPublicationsMatch,
  type CallTransferActor,
  type CallTransferCause,
  type CallTransportPolicyStatus,
  type CallExpectedPublication,
} from "@threahq/types"
import { withTransaction, withClient } from "../../db"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import {
  callCfSessionCreateTotal,
  callCfSessionCreateDuration,
  callCfErrorsTotal,
  callTimeToJoinSeconds,
  callEndedTotal,
  callRingOutcomesTotal,
  callTransportPolicyDecisionsTotal,
  callTransportAdmissionTotal,
  callTransportTransfersTotal,
  callTransportPreparationDuration,
} from "../../lib/observability"
import {
  callId,
  callInvitationId,
  callParticipantId,
  callEndpointId,
  callTransferId,
  callTransferObligationId,
  callTransportPolicyId,
  callTransportSessionId,
  eventId,
} from "../../lib/id"
import { assertStreamWritable, StreamMemberRepository, StreamRepository, StreamEventRepository } from "../streams"
import type { Stream } from "../streams"
import { UserRepository } from "../workspaces"
import type { FeatureFlagService } from "../feature-flags"
import { ActivityRepository, insertActivityCreatedEvents } from "../activity"
import { OutboxRepository } from "../../lib/outbox"
import { checkCallAccess } from "./access"
import {
  CallRepository,
  CallInvitationRepository,
  CallParticipantRepository,
  CallEndpointRepository,
  type Call,
  type CallInvitation,
  type CallParticipant,
  type CallEndpoint,
  type CallRosterEntry,
} from "./repository"
import {
  CallTransferRepository,
  CallTransportSessionRepository,
  CallTransferObligationRepository,
  type CallTransportTransferRow,
  type CallTransportSessionRow,
  type CallTransferObligationRow,
} from "./transfer-repository"
import { CallTransportPolicyRepository, type CallTransportPolicyState } from "./policy-repository"
import { decideCallTransportPolicy } from "./policy"
import {
  EMPTY_GRACE_MS,
  ENDPOINT_LEASE_TTL_MS,
  INVITATION_TTL_MS,
  CALL_PRODUCT_CAP,
  CALL_P2P_THRESHOLD,
  CALL_ADMISSION_RETRY_AFTER_MS,
  CALL_POLICY_SWEEP_BATCH_SIZE,
  CALL_TRANSFER_RECOVERY_TIMEOUT_MS,
  type CallMode,
  type MediaState,
  type PublishedTrack,
} from "./config"
import type { TurnCredentialIssuer, TurnCredentials } from "./turn"
import {
  CloudflareRealtimeError,
  type RealtimeMediaApi,
  type SessionDescription,
  type LocalTrackRequest,
  type RemoteTrackRequest,
  type TracksResult,
  type RenegotiateResult,
  type CloseTracksResult,
} from "./cloudflare"

type CfOperation = "session_create" | "publish_tracks" | "pull_tracks" | "renegotiate" | "close_tracks"

function expectedTransferPublications(
  endpoints: CallEndpoint[],
  subscriberEndpointId: string
): CallExpectedPublication[] {
  return endpoints.flatMap((publisher) => {
    const mediaIncarnation = publisher.mediaIncarnation
    if (publisher.id === subscriberEndpointId || !mediaIncarnation) return []
    return publisher.publishedTracks.flatMap((track) =>
      track.kind === "mic" || track.kind === "camera"
        ? [
            {
              endpointId: publisher.id,
              endpointEpoch: publisher.epoch,
              mediaIncarnation,
              kind: track.kind,
              publicationId: track.publicationId ?? track.trackName,
              publicationRevision: publisher.publicationRevision,
              ...(track.kind === "mic" ? { muted: publisher.mediaState.muted ?? false } : {}),
            },
          ]
        : []
    )
  })
}

function canCoordinateTransfer(endpoint: CallEndpoint): boolean {
  return endpoint.transferCapability === "transport-transfer-v1"
}

function canUseP2p(endpoint: CallEndpoint): boolean {
  return endpoint.transportCapability === "p2p-v1" && canCoordinateTransfer(endpoint)
}

function pullRefKey(sessionId: string, trackName: string): string {
  return JSON.stringify([sessionId, trackName])
}

export interface StartCallResult {
  call: Call
  created: boolean
  participant: CallParticipant
  endpoint: CallEndpoint
  chatAnchorId: string | null
  supersededEndpointId: string | null
}

interface CallP2pEligibility {
  callsP2pEnabled: boolean
  turnConfigured: boolean
}

export interface JoinCallResult {
  call: Call
  participant: CallParticipant
  endpoint: CallEndpoint
  supersededEndpointId: string | null
}

export interface CallRosterSnapshot {
  rosterVersion: number
  roster: CallRosterEntry[]
  mediaTransport: "sfu" | "p2p"
  transportGeneration: number
  transfer?: CallTransportTransfer | null
  policy?: CallTransportPolicyStatus | null
}

export class CallService {
  private readonly pool: Pool
  private readonly cloudflare: RealtimeMediaApi | null
  private readonly turnIssuer: TurnCredentialIssuer | null
  private readonly featureFlagService: FeatureFlagService
  private readonly emptyGraceMs: number
  private policySweepAfterCallId: string | null = null

  constructor(deps: {
    pool: Pool
    featureFlagService: FeatureFlagService
    cloudflare?: RealtimeMediaApi | null
    turnIssuer?: TurnCredentialIssuer | null
    emptyGraceMs?: number
  }) {
    this.pool = deps.pool
    this.featureFlagService = deps.featureFlagService
    this.cloudflare = deps.cloudflare ?? null
    this.turnIssuer = deps.turnIssuer ?? null
    this.emptyGraceMs = deps.emptyGraceMs ?? EMPTY_GRACE_MS
  }

  async validateP2pSignal(params: {
    workspaceId: string
    callId: string
    userId: string
    senderEndpointId: string
    senderEpoch: number
    senderIncarnation: string
    senderConnectionSeq: number
    recipientEndpointId: string
    recipientEpoch: number
    recipientMediaIncarnation: string
    generation: number
  }): Promise<void> {
    const access = await checkCallAccess(this.pool, {
      workspaceId: params.workspaceId,
      callId: params.callId,
      userId: params.userId,
    })
    if (!access) {
      throw new HttpError("P2P signaling generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    }
    const [sender, recipient, senderSession, recipientSession] = await Promise.all([
      CallEndpointRepository.findById(this.pool, params.workspaceId, params.senderEndpointId),
      CallEndpointRepository.findById(this.pool, params.workspaceId, params.recipientEndpointId),
      CallTransportSessionRepository.find(this.pool, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        endpointId: params.senderEndpointId,
        generation: params.generation,
      }),
      CallTransportSessionRepository.find(this.pool, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        endpointId: params.recipientEndpointId,
        generation: params.generation,
      }),
    ])
    const activeGeneration =
      access.call.mediaTransport === "p2p" && access.call.transportGeneration === params.generation
    const recordedGeneration =
      senderSession?.mediaTransport === "p2p" &&
      recipientSession?.mediaTransport === "p2p" &&
      senderSession.endpointEpoch === params.senderEpoch &&
      senderSession.mediaIncarnation === params.senderIncarnation &&
      recipientSession.endpointEpoch === params.recipientEpoch &&
      recipientSession.mediaIncarnation === params.recipientMediaIncarnation
    if (!activeGeneration && !recordedGeneration) {
      throw new HttpError("P2P signaling generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    }
    const senderCurrent =
      sender?.callId === params.callId &&
      sender.epoch === params.senderEpoch &&
      sender.mediaIncarnation === params.senderIncarnation &&
      sender.connectionSeq === params.senderConnectionSeq &&
      sender.transportCapability === "p2p-v1" &&
      sender.status === "connected" &&
      sender.leaseExpiresAt.getTime() > Date.now()
    const recipientCurrent =
      params.recipientEndpointId !== params.senderEndpointId &&
      recipient?.callId === params.callId &&
      recipient.epoch === params.recipientEpoch &&
      recipient.mediaIncarnation === params.recipientMediaIncarnation &&
      recipient.transportCapability === "p2p-v1" &&
      recipient.status !== "closed" &&
      recipient.leaseExpiresAt.getTime() > Date.now()
    if (!senderCurrent || !recipientCurrent) {
      throw new HttpError("P2P signaling endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
    }
  }

  async setP2pPublications(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    endpointEpoch: number
    endpointConnectionSeq: number
    mediaIncarnation: string
    generation: number
    revision: number
    publications: Array<{ kind: "mic" | "camera"; publicationId: string }>
  }): Promise<CallRosterSnapshot> {
    const access = await checkCallAccess(this.pool, params)
    if (!access) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
    return withTransaction(this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!call) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      if (
        !endpoint ||
        endpoint.callId !== params.callId ||
        endpoint.epoch !== params.endpointEpoch ||
        endpoint.connectionSeq !== params.endpointConnectionSeq ||
        endpoint.mediaIncarnation !== params.mediaIncarnation ||
        endpoint.status !== "connected" ||
        endpoint.leaseExpiresAt.getTime() <= Date.now()
      ) {
        throw new HttpError("P2P publication endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
      }
      const activeGeneration = call.mediaTransport === "p2p" && call.transportGeneration === params.generation
      const targetSession = activeGeneration
        ? null
        : await CallTransportSessionRepository.find(client, {
            workspaceId: params.workspaceId,
            callId: params.callId,
            endpointId: params.endpointId,
            generation: params.generation,
          })
      if (
        !activeGeneration &&
        (targetSession?.mediaTransport !== "p2p" ||
          targetSession.endpointEpoch !== params.endpointEpoch ||
          targetSession.mediaIncarnation !== params.mediaIncarnation)
      ) {
        throw new HttpError("P2P publication generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
      }
      const previousTracks = targetSession?.publishedTracks ?? endpoint.publishedTracks
      const currentRevision = targetSession?.publicationRevision ?? endpoint.publicationRevision
      if (params.revision < currentRevision) {
        throw new HttpError("P2P publication revision is stale", { status: 409, code: "CALL_STALE_PUBLICATION" })
      }
      if (params.revision === currentRevision) {
        return {
          rosterVersion: call.rosterVersion,
          roster: await CallParticipantRepository.listRoster(client, params.workspaceId, params.callId),
          mediaTransport: call.mediaTransport,
          transportGeneration: call.transportGeneration,
        }
      }
      const publishedTracks: PublishedTrack[] = params.publications.map((publication) => ({
        kind: publication.kind,
        trackName: `${params.endpointId}:${publication.kind}`,
        publicationId: publication.publicationId,
        transportGeneration: params.generation,
      }))
      const updated = targetSession
        ? await CallTransportSessionRepository.setPublications(client, {
            workspaceId: params.workspaceId,
            id: targetSession.id,
            endpointEpoch: params.endpointEpoch,
            mediaIncarnation: params.mediaIncarnation,
            generation: params.generation,
            revision: params.revision,
            tracks: publishedTracks,
          })
        : await CallEndpointRepository.setPublishedTracks(client, {
            workspaceId: params.workspaceId,
            id: params.endpointId,
            mediaIncarnation: params.mediaIncarnation,
            publishedTracks,
            publicationRevision: params.revision,
          })
      if (!updated)
        throw new HttpError("P2P publication endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      await this.reconcileTransferPublications(client, call, endpoint, previousTracks, publishedTracks, params.revision)
      return {
        rosterVersion: rosterVersion ?? call.rosterVersion,
        roster: await CallParticipantRepository.listRoster(client, params.workspaceId, params.callId),
        mediaTransport: call.mediaTransport,
        transportGeneration: call.transportGeneration,
      }
    })
  }

  async issueTurnCredentials(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
  }): Promise<TurnCredentials> {
    const { call, endpoint } = await this.fenceEndpoint(params)
    const generation = params.generation ?? call.transportGeneration
    const targetSession =
      call.transportGeneration === generation
        ? null
        : await CallTransportSessionRepository.find(this.pool, {
            workspaceId: params.workspaceId,
            callId: params.callId,
            endpointId: params.endpointId,
            generation,
          })
    const authorizedGeneration =
      (call.mediaTransport === "p2p" && call.transportGeneration === generation) ||
      (targetSession?.mediaTransport === "p2p" &&
        targetSession.endpointEpoch === endpoint.epoch &&
        targetSession.mediaIncarnation === params.mediaIncarnation)
    if (
      !authorizedGeneration ||
      endpoint.transportCapability !== "p2p-v1" ||
      endpoint.leaseExpiresAt.getTime() <= Date.now()
    ) {
      throw new HttpError("TURN credentials require a live P2P endpoint", { status: 403, code: "CALL_P2P_UNAVAILABLE" })
    }
    if (!this.turnIssuer) {
      throw new HttpError("TURN credentials are not configured", { status: 503, code: "CALL_TURN_UNAVAILABLE" })
    }
    return this.turnIssuer.issue()
  }

  async requestTransportTransfer(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    target: CallMediaTransport
    idempotencyKey: string
  }): Promise<CallRosterSnapshot> {
    if (
      params.target === "p2p" &&
      (await this.featureFlagService.getWorkspaceFlag(params.workspaceId, "callsP2p")) !== "on"
    ) {
      throw new HttpError("P2P calls are not enabled", { status: 404, code: "CALL_P2P_UNAVAILABLE" })
    }
    await checkCallAccess(this.pool, params).then((access) => {
      if (!access) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
    })
    await withTransaction(this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!call || call.status === "ended")
        throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      const requester = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      const requesterParticipant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (
        !requester ||
        !requesterParticipant ||
        requester.participantId !== requesterParticipant.id ||
        requester.callId !== call.id ||
        requester.status !== "connected" ||
        requester.leaseExpiresAt.getTime() <= Date.now() ||
        requester.transferCapability !== "transport-transfer-v1"
      ) {
        throw new HttpError("Transfer requires a capable live endpoint", {
          status: 403,
          code: "CALL_TRANSFER_UNAVAILABLE",
        })
      }
      const endpoints = await CallEndpointRepository.listLiveByCall(client, call.workspaceId, call.id)
      if (params.target === "p2p") {
        if (!this.turnIssuer) {
          throw new HttpError("TURN credentials are not configured", { status: 503, code: "CALL_TURN_UNAVAILABLE" })
        }
        if (!endpoints.every(canUseP2p)) {
          throw new HttpError("A participant must update before using P2P", {
            status: 409,
            code: "CALL_P2P_CAPABILITY_REQUIRED",
          })
        }
      }
      await this.createTransportTransition(client, call, {
        target: params.target,
        cause: "explicit",
        actor: { type: "human", userId: params.userId, endpointId: params.endpointId },
        idempotencyKey: params.idempotencyKey,
        endpoints,
      })
      const currentPolicy = await CallTransportPolicyRepository.findForUpdate(client, call.workspaceId, call.id)
      const held = {
        admittedCount: endpoints.length,
        desiredTransport: params.target,
        eligibilityDeadline: null,
        eligibilityGeneration: 0,
        sourceTransportGeneration: call.transportGeneration,
        explicitHoldTarget: params.target,
        explicitHoldAdmittedCount: endpoints.length,
        latestReason: "explicit_hold" as const,
      }
      if (currentPolicy) await CallTransportPolicyRepository.update(client, { ...currentPolicy, ...held })
      else
        await CallTransportPolicyRepository.insert(client, {
          id: callTransportPolicyId(),
          workspaceId: call.workspaceId,
          callId: call.id,
          ...held,
        })
    })
    return this.getRosterSnapshot(params.workspaceId, params.callId)
  }

  private async createTransportTransition(
    client: PoolClient,
    call: Call,
    intent: {
      target: CallMediaTransport
      cause: CallTransferCause
      actor: CallTransferActor
      idempotencyKey: string
      endpoints?: CallEndpoint[]
    }
  ): Promise<CallTransportTransferRow | null> {
    const duplicate = await CallTransferRepository.findByIdempotencyKey(
      client,
      call.workspaceId,
      call.id,
      intent.idempotencyKey
    )
    if (duplicate) return duplicate
    const unsettled = await CallTransferRepository.findUnsettled(client, call.workspaceId, call.id)
    if (unsettled) {
      if (unsettled.targetTransport === intent.target) return unsettled
      if (intent.cause === "explicit") {
        throw new HttpError("Another transport transfer is active", { status: 409, code: "CALL_TRANSFER_CONFLICT" })
      }
      return null
    }
    if (call.mediaTransport === intent.target) {
      if (intent.cause === "explicit") {
        throw new HttpError("Call already uses this transport", {
          status: 409,
          code: "CALL_TRANSPORT_ALREADY_ACTIVE",
        })
      }
      return null
    }
    const endpoints =
      intent.endpoints ?? (await CallEndpointRepository.listLiveByCall(client, call.workspaceId, call.id))
    if (endpoints.some((endpoint) => !canCoordinateTransfer(endpoint))) {
      if (intent.cause !== "explicit") return null
      throw new HttpError("A participant must update before transfer", {
        status: 409,
        code: "CALL_TRANSFER_CAPABILITY_REQUIRED",
      })
    }
    const generation =
      (await CallTransferRepository.maxGeneration(client, call.workspaceId, call.id, call.transportGeneration)) + 1
    const transferId = callTransferId()
    const row = await CallTransferRepository.insert(client, {
      id: transferId,
      workspaceId: call.workspaceId,
      callId: call.id,
      generation,
      sourceGeneration: call.transportGeneration,
      sourceTransport: call.mediaTransport,
      targetGeneration: generation,
      targetTransport: intent.target,
      membershipRevision: call.rosterVersion,
      phase: "preparing",
      cause: intent.cause,
      actor: intent.actor,
      idempotencyKey: intent.idempotencyKey,
      requestedBy: intent.actor.type === "human" ? intent.actor.userId : null,
      prepareDeadline: new Date(Date.now() + 30_000),
      recoveryDeadline: null,
    })
    for (const endpoint of endpoints) {
      if (!endpoint.mediaIncarnation) continue
      const source = await CallTransportSessionRepository.find(client, {
        workspaceId: call.workspaceId,
        callId: call.id,
        endpointId: endpoint.id,
        generation: call.transportGeneration,
      })
      if (!source) {
        await CallTransportSessionRepository.insert(client, {
          id: callTransportSessionId(),
          workspaceId: call.workspaceId,
          callId: call.id,
          endpointId: endpoint.id,
          endpointEpoch: endpoint.epoch,
          mediaIncarnation: endpoint.mediaIncarnation,
          transportGeneration: call.transportGeneration,
          mediaTransport: call.mediaTransport,
          status: "active",
          providerSessionId: endpoint.cfSessionId,
          publicationRevision: endpoint.publicationRevision,
          publishedTracks: endpoint.publishedTracks,
        })
      }
      await CallTransportSessionRepository.insert(client, {
        id: callTransportSessionId(),
        workspaceId: call.workspaceId,
        callId: call.id,
        endpointId: endpoint.id,
        endpointEpoch: endpoint.epoch,
        mediaIncarnation: endpoint.mediaIncarnation,
        transportGeneration: generation,
        mediaTransport: intent.target,
        status: "preparing",
        providerSessionId: null,
        publicationRevision: 0,
        publishedTracks: [],
      })
      const expected = expectedTransferPublications(endpoints, endpoint.id)
      await CallTransferObligationRepository.insert(client, {
        id: callTransferObligationId(),
        workspaceId: call.workspaceId,
        transferId,
        callId: call.id,
        endpointId: endpoint.id,
        endpointEpoch: endpoint.epoch,
        mediaIncarnation: endpoint.mediaIncarnation,
        membershipRevision: call.rosterVersion,
        trackRevision: endpoint.publicationRevision,
        expectedPublications: expected,
      })
    }
    await this.emitTransferChanged(client, call.streamId, row)
    callTransportTransfersTotal.inc({ cause: intent.cause, target: intent.target })
    return row
  }

  async acknowledgeTransferReady(
    params: { workspaceId: string; callId: string; userId: string } & CallTransferReadyAck
  ): Promise<CallRosterSnapshot> {
    await withTransaction(this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      let transfer = await CallTransferRepository.findById(client, params.workspaceId, params.transferId)
      if (
        !call ||
        !transfer ||
        transfer.callId !== call.id ||
        transfer.targetGeneration !== params.generation ||
        (transfer.phase !== "preparing" && transfer.phase !== "committing")
      )
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      const participant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (
        !endpoint ||
        !participant ||
        endpoint.participantId !== participant.id ||
        endpoint.callId !== call.id ||
        endpoint.epoch !== params.endpointEpoch ||
        endpoint.mediaIncarnation !== params.mediaIncarnation ||
        endpoint.status !== "connected" ||
        endpoint.leaseExpiresAt.getTime() <= Date.now() ||
        endpoint.transferCapability !== "transport-transfer-v1"
      )
        throw new HttpError("Transfer endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
      const targetSession = await CallTransportSessionRepository.find(client, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        endpointId: params.endpointId,
        generation: params.generation,
      })
      const obligation = await this.findObligation(client, transfer, params.endpointId)
      if (
        !targetSession ||
        targetSession.publicationRevision !== params.trackRevision ||
        (targetSession.mediaTransport === "sfu" && !targetSession.providerSessionId)
      ) {
        throw new HttpError("Target media session is not ready", { status: 409, code: "CALL_TARGET_NOT_READY" })
      }
      if (!obligation || !callPublicationsMatch(obligation.expectedPublications, params.readyPublications)) {
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      }
      const updated = await CallTransferObligationRepository.acknowledgeReady(client, {
        ...params,
        readyPublications: params.readyPublications,
      })
      if (!updated)
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      if (
        !obligation.ownPublicationsReady ||
        !callPublicationsMatch(obligation.readyPublications, params.readyPublications)
      )
        transfer = await this.touchAcknowledgedTransfer(client, transfer)
      const obligations = await CallTransferObligationRepository.list(client, params.workspaceId, transfer.id)
      const allReady = obligations.every(
        (item) => item.ownPublicationsReady && callPublicationsMatch(item.expectedPublications, item.readyPublications)
      )
      if (allReady && transfer.phase === "preparing") {
        const committing = await CallTransferRepository.transition(client, {
          workspaceId: params.workspaceId,
          id: transfer.id,
          generation: transfer.generation,
          from: "preparing",
          version: transfer.version,
          to: "committing",
          recoveryDeadline: new Date(Date.now() + CALL_TRANSFER_RECOVERY_TIMEOUT_MS),
        })
        if (committing) await this.emitTransferChanged(client, call.streamId, committing)
      }
    })
    return this.getRosterSnapshot(params.workspaceId, params.callId)
  }

  async acknowledgeTransferSwitched(
    params: { workspaceId: string; callId: string; userId: string } & CallTransferSwitchedAck
  ): Promise<CallRosterSnapshot> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const providerSessionIds = await withTransaction(this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      let transfer = await CallTransferRepository.findById(client, params.workspaceId, params.transferId)
      if (
        !call ||
        !transfer ||
        transfer.callId !== call.id ||
        transfer.targetGeneration !== params.generation ||
        !["committing", "draining", "completed"].includes(transfer.phase)
      )
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      const participant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (
        !endpoint ||
        !participant ||
        endpoint.participantId !== participant.id ||
        endpoint.callId !== call.id ||
        endpoint.epoch !== params.endpointEpoch ||
        endpoint.mediaIncarnation !== params.mediaIncarnation ||
        endpoint.status !== "connected" ||
        endpoint.leaseExpiresAt.getTime() <= Date.now() ||
        endpoint.transferCapability !== "transport-transfer-v1"
      )
        throw new HttpError("Transfer endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
      const prior = await this.findObligation(client, transfer, params.endpointId)
      const updated = await CallTransferObligationRepository.acknowledgeSwitched(client, params)
      if (!updated)
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      if (!prior?.switched) transfer = await this.touchAcknowledgedTransfer(client, transfer)
      const obligations = await CallTransferObligationRepository.list(client, params.workspaceId, transfer.id)
      if (transfer.phase === "committing" && obligations.every((item) => item.switched)) {
        const committed = await CallRepository.commitTransportGeneration(client, {
          workspaceId: params.workspaceId,
          id: call.id,
          sourceGeneration: transfer.sourceGeneration,
          targetGeneration: transfer.targetGeneration,
          targetTransport: transfer.targetTransport,
        })
        if (!committed)
          throw new HttpError("Transfer generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
        await CallTransportSessionRepository.projectGenerationToEndpoints(client, {
          workspaceId: params.workspaceId,
          callId: call.id,
          generation: transfer.targetGeneration,
        })
        await CallTransportSessionRepository.setStatusForGeneration(client, {
          workspaceId: params.workspaceId,
          callId: call.id,
          generation: transfer.targetGeneration,
          from: ["preparing", "ready"],
          to: "active",
        })
        await CallTransportSessionRepository.setStatusForGeneration(client, {
          workspaceId: params.workspaceId,
          callId: call.id,
          generation: transfer.sourceGeneration,
          from: ["active", "ready"],
          to: "draining",
        })
        const draining = await CallTransferRepository.transition(client, {
          workspaceId: params.workspaceId,
          id: transfer.id,
          generation: transfer.generation,
          from: "committing",
          version: transfer.version,
          to: "draining",
        })
        if (draining) {
          await CallTransferObligationRepository.markAllSourceReleased(client, params.workspaceId, transfer.id)
          const closed = await CallTransportSessionRepository.closeGeneration(client, {
            workspaceId: params.workspaceId,
            callId: call.id,
            generation: transfer.sourceGeneration,
          })
          const completed = await CallTransferRepository.transition(client, {
            workspaceId: params.workspaceId,
            id: transfer.id,
            generation: transfer.generation,
            from: "draining",
            version: draining.version,
            to: "completed",
          })
          if (completed) {
            await this.emitTransferChanged(client, call.streamId, completed)
            if (transfer.prepareDeadline)
              callTransportPreparationDuration.observe(
                Math.max(0, (Date.now() - (transfer.prepareDeadline.getTime() - 30_000)) / 1000)
              )
            const committedCall = (await CallRepository.findById(client, call.workspaceId, call.id)) ?? call
            await this.reconcileTransportPolicyLocked(client, committedCall, eligibility)
          }
          return closed.flatMap((session) => (session.providerSessionId ? [session.providerSessionId] : []))
        }
      }
      return [] as string[]
    })
    for (const sessionId of new Set(providerSessionIds)) await this.bestEffortCloseSession(sessionId)
    return this.getRosterSnapshot(params.workspaceId, params.callId)
  }

  async acknowledgeTransferRestored(
    params: { workspaceId: string; callId: string; userId: string } & CallTransferRestoredAck
  ): Promise<CallRosterSnapshot> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const providerSessionIds = await withTransaction(this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      let transfer = await CallTransferRepository.findById(client, params.workspaceId, params.transferId)
      if (
        !call ||
        !transfer ||
        transfer.callId !== call.id ||
        transfer.targetGeneration !== params.generation ||
        (transfer.phase !== "aborting" && transfer.phase !== "failed")
      ) {
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      }
      const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      const participant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (
        !endpoint ||
        !participant ||
        endpoint.participantId !== participant.id ||
        endpoint.callId !== call.id ||
        endpoint.epoch !== params.endpointEpoch ||
        endpoint.mediaIncarnation !== params.mediaIncarnation ||
        endpoint.status !== "connected" ||
        endpoint.leaseExpiresAt.getTime() <= Date.now() ||
        endpoint.transferCapability !== "transport-transfer-v1"
      ) {
        throw new HttpError("Transfer endpoint is stale", { status: 409, code: "CALL_STALE_ENDPOINT" })
      }
      const prior = await this.findObligation(client, transfer, params.endpointId)
      const updated = await CallTransferObligationRepository.acknowledgeRestored(client, params)
      if (!updated)
        throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
      if (!prior?.restoredToSource) transfer = await this.touchAcknowledgedTransfer(client, transfer)
      const obligations = await CallTransferObligationRepository.list(client, params.workspaceId, transfer.id)
      const liveEndpoints = await CallEndpointRepository.listLiveByCall(client, params.workspaceId, params.callId)
      const allCurrentRestored = liveEndpoints.every((current) =>
        obligations.some(
          (item) =>
            item.endpointId === current.id &&
            item.endpointEpoch === current.epoch &&
            item.mediaIncarnation === current.mediaIncarnation &&
            item.restoredToSource
        )
      )
      if (transfer.phase !== "aborting" || !allCurrentRestored) return [] as string[]
      const closed = await CallTransportSessionRepository.closeGeneration(client, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        generation: transfer.targetGeneration,
      })
      const failed = await CallTransferRepository.transition(client, {
        workspaceId: params.workspaceId,
        id: transfer.id,
        generation: transfer.generation,
        from: "aborting",
        version: transfer.version,
        to: "failed",
      })
      if (failed) {
        await this.emitTransferChanged(client, call.streamId, failed)
        await this.reconcileTransportPolicyLocked(client, call, eligibility)
      }
      return closed.flatMap((session) => (session.providerSessionId ? [session.providerSessionId] : []))
    })
    for (const sessionId of new Set(providerSessionIds)) await this.bestEffortCloseSession(sessionId)
    return this.getRosterSnapshot(params.workspaceId, params.callId)
  }

  async sweepTransportTransfers(now = new Date()): Promise<void> {
    const expired = await CallTransferRepository.listExpired(this.pool, now)
    for (const candidate of expired) {
      const cleanup = await withTransaction(this.pool, async (client) => {
        const call = await CallRepository.findByIdForUpdate(client, candidate.workspaceId, candidate.callId)
        const current = await CallTransferRepository.findExpired(client, {
          workspaceId: candidate.workspaceId,
          id: candidate.id,
          now,
        })
        if (!call || !current) return [] as string[]
        if (current.phase === "aborting") {
          const timedOut = await CallTransferRepository.markRecoveryTimedOut(client, {
            workspaceId: current.workspaceId,
            id: current.id,
            generation: current.generation,
            version: current.version,
          })
          if (timedOut) await this.emitTransferChanged(client, call.streamId, timedOut)
          return [] as string[]
        }
        if (current.phase === "committing" || current.phase === "draining") {
          const aborting = await CallTransferRepository.transition(client, {
            workspaceId: current.workspaceId,
            id: current.id,
            generation: current.generation,
            from: current.phase,
            version: current.version,
            to: "aborting",
            failureCode: "SWITCH_TIMEOUT",
            recoveryCode: "SOURCE_RESTORE_REQUIRED",
            recoveryDeadline: new Date(now.getTime() + CALL_TRANSFER_RECOVERY_TIMEOUT_MS),
          })
          if (aborting) await this.emitTransferChanged(client, call.streamId, aborting)
          return [] as string[]
        }
        const aborting = await CallTransferRepository.transition(client, {
          workspaceId: current.workspaceId,
          id: current.id,
          generation: current.generation,
          from: "preparing",
          version: current.version,
          to: "aborting",
          failureCode: "PREPARE_TIMEOUT",
          recoveryCode: "SOURCE_RETAINED",
        })
        if (!aborting) return [] as string[]
        const closed = await CallTransportSessionRepository.closeGeneration(client, {
          workspaceId: current.workspaceId,
          callId: current.callId,
          generation: current.targetGeneration,
        })
        const failed = await CallTransferRepository.transition(client, {
          workspaceId: current.workspaceId,
          id: current.id,
          generation: current.generation,
          from: "aborting",
          version: aborting.version,
          to: "failed",
        })
        if (failed) await this.emitTransferChanged(client, call.streamId, failed)
        return closed.map((session) => session.providerSessionId).filter((id): id is string => Boolean(id))
      })
      for (const sessionId of cleanup) await this.bestEffortCloseSession(sessionId)
    }
  }

  private async touchAcknowledgedTransfer(
    client: PoolClient,
    transfer: CallTransportTransferRow
  ): Promise<CallTransportTransferRow> {
    if (transfer.phase === "completed" || transfer.phase === "failed") return transfer
    const touched = await CallTransferRepository.touch(client, {
      workspaceId: transfer.workspaceId,
      id: transfer.id,
      generation: transfer.generation,
      version: transfer.version,
    })
    if (!touched) throw new HttpError("Transfer acknowledgement is stale", { status: 409, code: "CALL_STALE_TRANSFER" })
    return touched
  }

  private async findObligation(
    client: PoolClient,
    transfer: CallTransportTransferRow,
    endpointId: string
  ): Promise<CallTransferObligationRow | undefined> {
    const obligations = await CallTransferObligationRepository.list(client, transfer.workspaceId, transfer.id)
    return obligations.find((item) => item.endpointId === endpointId)
  }

  private async reconcileTransferPublications(
    client: PoolClient,
    call: Call,
    publisher: CallEndpoint,
    previous: PublishedTrack[],
    current: PublishedTrack[],
    publicationRevision: number
  ): Promise<void> {
    const transfer = await CallTransferRepository.findUnsettled(client, call.workspaceId, call.id)
    if (!transfer || (transfer.phase !== "preparing" && transfer.phase !== "committing") || !publisher.mediaIncarnation)
      return
    const changedKinds = (["mic", "camera"] as const).filter(
      (kind) =>
        JSON.stringify(previous.filter((track) => track.kind === kind)) !==
        JSON.stringify(current.filter((track) => track.kind === kind))
    )
    if (changedKinds.length === 0) return
    let revised = transfer
    if (transfer.phase === "committing") {
      const preparing = await CallTransferRepository.transition(client, {
        workspaceId: call.workspaceId,
        id: transfer.id,
        generation: transfer.generation,
        from: "committing",
        version: transfer.version,
        to: "preparing",
      })
      if (!preparing) return
      revised = preparing
    }
    for (const kind of changedKinds) {
      const expected = current
        .filter((track) => track.kind === kind)
        .map((track) => ({
          endpointId: publisher.id,
          endpointEpoch: publisher.epoch,
          mediaIncarnation: publisher.mediaIncarnation!,
          kind,
          publicationId: track.publicationId ?? track.trackName,
          publicationRevision,
          ...(kind === "mic" ? { muted: publisher.mediaState.muted ?? false } : {}),
        }))
      await CallTransferObligationRepository.revisePublisherKind(client, {
        workspaceId: call.workspaceId,
        transferId: revised.id,
        publisherEndpointId: publisher.id,
        kind,
        expected,
        publisherTrackRevision: publicationRevision,
      })
    }
    const touched = await CallTransferRepository.touch(client, {
      workspaceId: call.workspaceId,
      id: revised.id,
      generation: revised.generation,
      version: revised.version,
    })
    if (touched) await this.emitTransferChanged(client, call.streamId, touched)
  }

  private async reconcileTransferMute(client: PoolClient, call: Call, publisher: CallEndpoint): Promise<void> {
    let transfer = await CallTransferRepository.findUnsettled(client, call.workspaceId, call.id)
    if (!transfer || (transfer.phase !== "preparing" && transfer.phase !== "committing") || !publisher.mediaIncarnation)
      return
    if (transfer.phase === "committing") {
      const preparing = await CallTransferRepository.transition(client, {
        workspaceId: call.workspaceId,
        id: transfer.id,
        generation: transfer.generation,
        from: "committing",
        version: transfer.version,
        to: "preparing",
      })
      if (!preparing) return
      transfer = preparing
    }
    const expected = publisher.publishedTracks
      .filter((track) => track.kind === "mic")
      .map((track) => ({
        endpointId: publisher.id,
        endpointEpoch: publisher.epoch,
        mediaIncarnation: publisher.mediaIncarnation!,
        kind: "mic" as const,
        publicationId: track.publicationId ?? track.trackName,
        publicationRevision: publisher.publicationRevision,
        muted: publisher.mediaState.muted ?? false,
      }))
    await CallTransferObligationRepository.revisePublisherKind(client, {
      workspaceId: call.workspaceId,
      transferId: transfer.id,
      publisherEndpointId: publisher.id,
      kind: "mic",
      expected,
      publisherTrackRevision: publisher.publicationRevision,
    })
    const touched = await CallTransferRepository.touch(client, {
      workspaceId: call.workspaceId,
      id: transfer.id,
      generation: transfer.generation,
      version: transfer.version,
    })
    if (touched) await this.emitTransferChanged(client, call.streamId, touched)
  }

  private async reconcileTransferMembership(client: PoolClient, call: Call, membershipRevision: number): Promise<void> {
    let transfer = await CallTransferRepository.findUnsettled(client, call.workspaceId, call.id)
    if (!transfer || transfer.phase === "aborting") return
    if (transfer.phase === "committing") {
      const preparing = await CallTransferRepository.transition(client, {
        workspaceId: call.workspaceId,
        id: transfer.id,
        generation: transfer.generation,
        from: "committing",
        version: transfer.version,
        to: "preparing",
      })
      if (!preparing) return
      transfer = preparing
    }
    const revised = await CallTransferRepository.updateMembershipRevision(client, {
      workspaceId: call.workspaceId,
      id: transfer.id,
      generation: transfer.generation,
      version: transfer.version,
      membershipRevision,
    })
    if (!revised) return
    const endpoints = await CallEndpointRepository.listLiveByCall(client, call.workspaceId, call.id)
    const sessions = await CallTransportSessionRepository.listByCall(client, call.workspaceId, call.id)
    for (const mediaSession of sessions) {
      const endpoint = endpoints.find((item) => item.id === mediaSession.endpointId)
      if (!endpoint || endpoint.mediaIncarnation !== mediaSession.mediaIncarnation) {
        await CallTransportSessionRepository.closeForEndpoint(client, {
          workspaceId: call.workspaceId,
          callId: call.id,
          endpointId: mediaSession.endpointId,
          exceptIncarnation: endpoint?.mediaIncarnation ?? undefined,
        })
      }
    }
    for (const endpoint of endpoints) {
      if (!endpoint.mediaIncarnation) continue
      const generations = [
        { generation: revised.sourceGeneration, transport: revised.sourceTransport, status: "active" as const },
        {
          generation: revised.targetGeneration,
          transport: revised.targetTransport,
          status: revised.phase === "draining" ? ("active" as const) : ("preparing" as const),
        },
      ]
      for (const item of generations) {
        const existing = await CallTransportSessionRepository.find(client, {
          workspaceId: call.workspaceId,
          callId: call.id,
          endpointId: endpoint.id,
          generation: item.generation,
        })
        if (!existing)
          await CallTransportSessionRepository.insert(client, {
            id: callTransportSessionId(),
            workspaceId: call.workspaceId,
            callId: call.id,
            endpointId: endpoint.id,
            endpointEpoch: endpoint.epoch,
            mediaIncarnation: endpoint.mediaIncarnation,
            transportGeneration: item.generation,
            mediaTransport: item.transport,
            status: item.status,
            providerSessionId: item.generation === call.transportGeneration ? endpoint.cfSessionId : null,
            publicationRevision: item.generation === call.transportGeneration ? endpoint.publicationRevision : 0,
            publishedTracks:
              item.generation === call.transportGeneration
                ? endpoint.publishedTracks.map((track) => ({ ...track, transportGeneration: item.generation }))
                : [],
          })
      }
    }
    await CallTransferObligationRepository.replaceBarrier(client, call.workspaceId, revised.id)
    if (revised.phase !== "draining") {
      for (const endpoint of endpoints) {
        if (!endpoint.mediaIncarnation) continue
        const expected = expectedTransferPublications(endpoints, endpoint.id)
        await CallTransferObligationRepository.insert(client, {
          id: callTransferObligationId(),
          workspaceId: call.workspaceId,
          transferId: revised.id,
          callId: call.id,
          endpointId: endpoint.id,
          endpointEpoch: endpoint.epoch,
          mediaIncarnation: endpoint.mediaIncarnation,
          membershipRevision,
          trackRevision: endpoint.publicationRevision,
          expectedPublications: expected,
        })
      }
    }
    await this.emitTransferChanged(client, call.streamId, revised)
  }

  private async emitTransferChanged(
    client: PoolClient,
    streamId: string,
    transfer: CallTransportTransferRow
  ): Promise<void> {
    await OutboxRepository.insert(client, "call:transport_transfer_changed", {
      workspaceId: transfer.workspaceId,
      streamId,
      callId: transfer.callId,
      transferId: transfer.id,
      generation: transfer.generation,
      version: transfer.version,
      phase: transfer.phase,
    })
  }

  private requireCloudflare(): RealtimeMediaApi {
    if (!this.cloudflare) {
      throw new HttpError("Calls media is not configured", { status: 503, code: "CALLS_UNAVAILABLE" })
    }
    return this.cloudflare
  }

  async startCall(
    params: {
      workspaceId: string
      streamId: string
      userId: string
      mode: CallMode
      mediaIncarnation?: string
      expectedCallId?: string
      transportCapability?: CallTransportCapability
      transferCapability?: CallTransferCapability
      callsP2pEnabled?: boolean
      turnConfigured?: boolean
      takeover?: boolean
    },
    tx?: PoolClient
  ): Promise<StartCallResult> {
    const eligibility = {
      callsP2pEnabled: params.callsP2pEnabled ?? false,
      turnConfigured: params.turnConfigured === true,
    }
    const p2pEligible = eligibility.callsP2pEnabled && eligibility.turnConfigured
    const outcome = await withTransaction(tx ?? this.pool, async (client) => {
      const { target: stream } = await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        principal: { kind: "user", userId: params.userId },
      })

      const inserted = await CallRepository.insertIfNoActiveCall(client, {
        id: callId(),
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        startedBy: params.userId,
        mode: params.mode,
        mediaTransport:
          p2pEligible &&
          params.transportCapability === "p2p-v1" &&
          params.transferCapability === "transport-transfer-v1"
            ? "p2p"
            : "sfu",
      })

      let targetCallId: string
      let created: boolean
      if (inserted) {
        targetCallId = inserted.id
        created = true
      } else {
        const existing = await CallRepository.findOpenByStream(client, params.workspaceId, params.streamId)
        if (!existing) {
          throw new HttpError("Call start conflicted", { status: 409, code: "CALL_START_CONFLICT" })
        }
        targetCallId = existing.id
        created = false
      }

      if (params.expectedCallId && targetCallId !== params.expectedCallId) {
        throw new HttpError("Call has ended", { status: 409, code: "CALL_ENDED" })
      }

      if (!created) {
        const locked = await CallRepository.findByIdForUpdate(client, params.workspaceId, targetCallId)
        if (!locked) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
        await this.validateLockedAdmission(client, locked, params)
        const admissionError = await this.gateP2pAdmission(client, locked, params, eligibility)
        if (admissionError) return { admissionError }
      }

      const admitted = await this.joinLockedCall(client, {
        workspaceId: params.workspaceId,
        callId: targetCallId,
        userId: params.userId,
        mediaIncarnation: params.mediaIncarnation,
        takeover: params.takeover,
        transportCapability: params.transportCapability,
        transferCapability: params.transferCapability,
        admissionValidated: !created,
      })
      await this.reconcileTransportPolicyLocked(client, admitted.call, eligibility)

      let chatAnchorId: string | null
      if (created) {
        chatAnchorId = await this.appendCallStarted(client, {
          call: admitted.call,
          streamId: params.streamId,
          streamVisibility: stream.visibility,
          startedBy: params.userId,
        })
      } else {
        chatAnchorId = await CallRepository.findCallStartedEventId(
          client,
          params.workspaceId,
          params.streamId,
          targetCallId
        )
      }

      if (created && stream.type === StreamTypes.DM) {
        const peerId = await this.findDmPeer(client, params.workspaceId, params.streamId, params.userId)
        if (peerId) {
          const invitation = await CallInvitationRepository.insertRinging(client, {
            id: callInvitationId(),
            workspaceId: params.workspaceId,
            callId: targetCallId,
            inviteeUserId: peerId,
            inviterUserId: params.userId,
            expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          })
          const inviter = await UserRepository.findById(client, params.workspaceId, params.userId)
          await OutboxRepository.insert(client, "call:invitation_created", {
            workspaceId: params.workspaceId,
            targetUserId: peerId,
            attemptId: invitation.id,
            callId: targetCallId,
            streamId: params.streamId,
            inviter: { id: params.userId, name: inviter?.name ?? null },
            mode: params.mode,
            expiresAt: invitation.expiresAt.toISOString(),
            ringedAt: invitation.createdAt.toISOString(),
          })
        }
      }

      return {
        result: {
          call: admitted.call,
          created,
          participant: admitted.participant,
          endpoint: admitted.endpoint,
          chatAnchorId,
          supersededEndpointId: admitted.supersededEndpointId,
        },
        closedSessionIds: admitted.closedSessionIds,
      }
    })
    if ("admissionError" in outcome) throw outcome.admissionError
    const { result, closedSessionIds } = outcome
    if (!tx) {
      for (const sessionId of closedSessionIds) await this.bestEffortCloseSession(sessionId)
    }
    return result
  }

  async joinCall(
    params: {
      workspaceId: string
      callId: string
      userId: string
      takeover?: boolean
      mediaIncarnation?: string
      transportCapability?: CallTransportCapability
      transferCapability?: CallTransferCapability
    },
    tx?: PoolClient
  ): Promise<JoinCallResult> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const outcome = await withTransaction(tx ?? this.pool, async (client) => {
      const access = await checkCallAccess(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        callId: params.callId,
      })
      if (!access) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: access.call.streamId,
        principal: { kind: "user", userId: params.userId },
      })

      const locked = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!locked) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      await this.validateLockedAdmission(client, locked, params)
      const admissionError = await this.gateP2pAdmission(client, locked, params, eligibility)
      if (admissionError) return { admissionError }
      const joined = await this.joinLockedCall(client, { ...params, admissionValidated: true })
      await this.reconcileTransportPolicyLocked(client, joined.call, eligibility)
      return joined
    })
    if ("admissionError" in outcome) throw outcome.admissionError
    const { closedSessionIds, ...result } = outcome
    if (!tx) {
      for (const sessionId of closedSessionIds) await this.bestEffortCloseSession(sessionId)
    }
    return result
  }

  private async resolveP2pEligibility(workspaceId: string): Promise<CallP2pEligibility> {
    return {
      callsP2pEnabled: (await this.featureFlagService.getWorkspaceFlag(workspaceId, "callsP2p")) === "on",
      turnConfigured: this.turnIssuer !== null,
    }
  }

  private async reconcileTransportPolicyLocked(
    client: PoolClient,
    call: Call,
    eligibility: CallP2pEligibility,
    now = new Date()
  ): Promise<CallTransportPolicyState> {
    const endpoints = await CallEndpointRepository.listLiveByCall(client, call.workspaceId, call.id, now)
    let previous = await CallTransportPolicyRepository.findForUpdate(client, call.workspaceId, call.id)
    const unsettled = await CallTransferRepository.findUnsettled(client, call.workspaceId, call.id)
    const decision = decideCallTransportPolicy(previous, {
      now,
      activeTransport: call.mediaTransport,
      sourceTransportGeneration: call.transportGeneration,
      admittedCount: endpoints.length,
      ...eligibility,
      allCoordinatorCapable: endpoints.every(canCoordinateTransfer),
      allP2pCapable: endpoints.every((endpoint) => endpoint.transportCapability === "p2p-v1"),
      callActive: call.status !== "ended",
      transferTarget: unsettled?.targetTransport ?? null,
    })
    if (!previous) {
      previous = await CallTransportPolicyRepository.insert(client, {
        id: callTransportPolicyId(),
        workspaceId: call.workspaceId,
        callId: call.id,
        ...decision.state,
      })
    } else if (
      previous.admittedCount !== decision.state.admittedCount ||
      previous.desiredTransport !== decision.state.desiredTransport ||
      previous.eligibilityDeadline?.getTime() !== decision.state.eligibilityDeadline?.getTime() ||
      previous.eligibilityGeneration !== decision.state.eligibilityGeneration ||
      previous.sourceTransportGeneration !== decision.state.sourceTransportGeneration ||
      previous.explicitHoldTarget !== decision.state.explicitHoldTarget ||
      previous.explicitHoldAdmittedCount !== decision.state.explicitHoldAdmittedCount ||
      previous.latestReason !== decision.state.latestReason
    ) {
      previous = (await CallTransportPolicyRepository.update(client, { ...previous, ...decision.state })) ?? previous
    }
    callTransportPolicyDecisionsTotal.inc({
      target: decision.state.desiredTransport,
      reason: decision.state.latestReason,
    })
    if (decision.request) {
      await this.createTransportTransition(client, call, {
        ...decision.request,
        actor: { type: "system", policy: "call_transport" },
        idempotencyKey: `${call.id}:${previous.id}:${previous.version}:${decision.request.target}:${decision.request.cause}`,
        endpoints,
      })
    }
    return previous
  }

  private async validateLockedAdmission(
    client: PoolClient,
    call: Call,
    params: {
      workspaceId: string
      userId: string
      takeover?: boolean
      mediaIncarnation?: string
    }
  ): Promise<void> {
    const others = await CallParticipantRepository.countJoined(client, params.workspaceId, call.id, {
      excludeUserId: params.userId,
    })
    if (others >= CALL_PRODUCT_CAP) {
      throw new HttpError("Call is full", { status: 409, code: "CALL_FULL" })
    }

    const participant = await CallParticipantRepository.findByUser(client, params.workspaceId, call.id, params.userId)
    if (participant?.status === "removed") {
      throw new HttpError("Removed from this call", { status: 403, code: "CALL_PARTICIPANT_REMOVED" })
    }
    if (!participant || params.takeover) return

    const live = await CallEndpointRepository.findLiveByParticipant(client, params.workspaceId, participant.id)
    if (!live) return
    const incarnation = params.mediaIncarnation ?? null
    const rebindable =
      incarnation !== null &&
      (live.status === "reconnecting" || live.mediaIncarnation === null || live.mediaIncarnation === incarnation)
    if (!rebindable) {
      throw new HttpError("An active endpoint already exists for this user", {
        status: 409,
        code: "CALL_ENDPOINT_ACTIVE",
      })
    }
  }

  private async gateP2pAdmission(
    client: PoolClient,
    call: Call,
    params: {
      workspaceId: string
      userId: string
      takeover?: boolean
      mediaIncarnation?: string
      transportCapability?: CallTransportCapability
      transferCapability?: CallTransferCapability
    },
    eligibility: CallP2pEligibility
  ): Promise<HttpError | null> {
    if (call.mediaTransport !== "p2p") return null
    const participant = await CallParticipantRepository.findByUser(client, params.workspaceId, call.id, params.userId)
    const live = participant
      ? await CallEndpointRepository.findLiveByParticipant(client, params.workspaceId, participant.id)
      : null
    const replacesLiveEndpoint = live !== null && live.leaseExpiresAt.getTime() > Date.now()
    if (replacesLiveEndpoint && !params.takeover) return null
    const endpoints = await CallEndpointRepository.listLiveByCall(client, params.workspaceId, call.id)
    const thresholdAdmission = !replacesLiveEndpoint && endpoints.length >= CALL_P2P_THRESHOLD
    const entrantNeedsSfu =
      params.transportCapability !== "p2p-v1" || params.transferCapability !== "transport-transfer-v1"
    if (!thresholdAdmission && !entrantNeedsSfu) return null
    const incumbentsCapable = endpoints.every(canCoordinateTransfer)
    if (!incumbentsCapable) {
      callTransportAdmissionTotal.inc({ result: "blocked", reason: "legacy_incumbent" })
      await this.reconcileTransportPolicyLocked(client, call, eligibility)
      return new HttpError("P2P incumbents cannot coordinate an SFU transfer", {
        status: 409,
        code: "CALL_TRANSPORT_BLOCKED_LEGACY",
        details: {
          callId: call.id,
          target: "sfu",
          retryAfterMs: CALL_ADMISSION_RETRY_AFTER_MS,
          reason: "legacy_incumbent",
        },
      })
    }
    callTransportAdmissionTotal.inc({
      result: "retry",
      reason: thresholdAdmission ? "threshold" : "legacy_entrant",
    })
    const latestTransferGeneration = await CallTransferRepository.maxGeneration(
      client,
      call.workspaceId,
      call.id,
      call.transportGeneration
    )
    await this.createTransportTransition(client, call, {
      target: "sfu",
      cause: "automatic_threshold",
      actor: { type: "system", policy: "call_transport" },
      idempotencyKey: `${call.id}:${call.transportGeneration}:admission:sfu:${latestTransferGeneration}`,
      endpoints,
    })
    await this.reconcileTransportPolicyLocked(client, call, eligibility)
    return new HttpError("Call transport is preparing", {
      status: 409,
      code: "CALL_TRANSPORT_PREPARING",
      details: {
        callId: call.id,
        target: "sfu",
        retryAfterMs: CALL_ADMISSION_RETRY_AFTER_MS,
        reason: thresholdAdmission ? "threshold" : "legacy_entrant",
      },
    })
  }

  async sweepTransportPolicy(now = new Date()): Promise<void> {
    const [due, safety] = await Promise.all([
      CallTransportPolicyRepository.listDue(this.pool, now),
      CallTransportPolicyRepository.listPeriodicCandidates(
        this.pool,
        this.policySweepAfterCallId,
        CALL_POLICY_SWEEP_BATCH_SIZE
      ),
    ])
    this.policySweepAfterCallId = safety.length < CALL_POLICY_SWEEP_BATCH_SIZE ? null : (safety.at(-1)?.callId ?? null)
    const candidates = new Map<string, { workspaceId: string; callId: string; due: CallTransportPolicyState | null }>()
    for (const candidate of safety)
      candidates.set(`${candidate.workspaceId}:${candidate.callId}`, { ...candidate, due: null })
    for (const candidate of due)
      candidates.set(`${candidate.workspaceId}:${candidate.callId}`, { ...candidate, due: candidate })
    const eligibilityByWorkspace = new Map<string, CallP2pEligibility>()
    for (const workspaceId of new Set([...candidates.values()].map((candidate) => candidate.workspaceId))) {
      eligibilityByWorkspace.set(workspaceId, await this.resolveP2pEligibility(workspaceId))
    }
    for (const candidate of candidates.values()) {
      const eligibility = eligibilityByWorkspace.get(candidate.workspaceId)
      if (!eligibility) continue
      await withTransaction(this.pool, async (client) => {
        const call = await CallRepository.findByIdForUpdate(client, candidate.workspaceId, candidate.callId)
        if (!call) return
        if (candidate.due) {
          const current = await CallTransportPolicyRepository.findForUpdate(
            client,
            candidate.workspaceId,
            candidate.callId
          )
          if (
            !current ||
            current.version !== candidate.due.version ||
            current.eligibilityGeneration !== candidate.due.eligibilityGeneration ||
            current.eligibilityDeadline?.getTime() !== candidate.due.eligibilityDeadline?.getTime() ||
            current.sourceTransportGeneration !== candidate.due.sourceTransportGeneration
          )
            return
        }
        await this.reconcileTransportPolicyLocked(client, call, eligibility, now)
      })
    }
  }

  private async joinLockedCall(
    client: PoolClient,
    params: {
      workspaceId: string
      callId: string
      userId: string
      takeover?: boolean
      mediaIncarnation?: string
      transportCapability?: CallTransportCapability
      transferCapability?: CallTransferCapability
      admissionValidated?: boolean
    }
  ): Promise<JoinCallResult & { closedSessionIds: string[] }> {
    let call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
    if (!call) {
      throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
    }
    if (call.status === "ended") {
      throw new HttpError("Call has ended", { status: 409, code: "CALL_ENDED" })
    }
    if (call.status === "empty_grace") {
      call = (await CallRepository.reviveFromGrace(client, params.workspaceId, params.callId)) ?? call
    }

    if (call.mediaTransport === "p2p" && params.transportCapability !== "p2p-v1") {
      throw new HttpError("This call requires a client with P2P support", {
        status: 409,
        code: "CALL_P2P_UNSUPPORTED_CLIENT",
      })
    }

    if (!params.admissionValidated) await this.validateLockedAdmission(client, call, params)
    const participant = await this.admitParticipant(client, { call, userId: params.userId, invitedBy: null })

    const incarnation = params.mediaIncarnation ?? null
    const live = await CallEndpointRepository.findLiveByParticipant(client, params.workspaceId, participant.id)
    const { endpoint, closedCfSessionId, supersededEndpointId } = await this.admitEndpoint(client, {
      params,
      participant,
      live,
      incarnation,
    })

    const accepted = await CallInvitationRepository.acceptRingingForUser(client, {
      workspaceId: params.workspaceId,
      callId: params.callId,
      inviteeUserId: params.userId,
    })
    for (const invitation of accepted) {
      await this.emitSettled(client, invitation, "accepted")
    }

    const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
    await this.reconcileTransferMembership(client, call, rosterVersion ?? call.rosterVersion + 1)
    await this.emitParticipantsChanged(client, params.workspaceId, call.streamId, params.callId)

    return {
      call,
      participant,
      endpoint,
      supersededEndpointId,
      closedSessionIds: closedCfSessionId ? [closedCfSessionId] : [],
    }
  }

  private async admitEndpoint(
    client: PoolClient,
    args: {
      params: {
        workspaceId: string
        callId: string
        takeover?: boolean
        transportCapability?: CallTransportCapability
        transferCapability?: CallTransferCapability
      }
      participant: CallParticipant
      live: CallEndpoint | null
      incarnation: string | null
    }
  ): Promise<{ endpoint: CallEndpoint; closedCfSessionId: string | null; supersededEndpointId: string | null }> {
    const { params, participant, live, incarnation } = args
    const leaseExpiresAt = new Date(Date.now() + ENDPOINT_LEASE_TTL_MS)
    let closedCfSessionId: string | null = null
    let supersededEndpointId: string | null = null

    if (live) {
      const rebindable =
        incarnation !== null &&
        (live.status === "reconnecting" || live.mediaIncarnation === null || live.mediaIncarnation === incarnation)
      if (rebindable) {
        const rebound = await CallEndpointRepository.rebind(client, {
          workspaceId: params.workspaceId,
          id: live.id,
          mediaIncarnation: incarnation,
          transportCapability: params.transportCapability ?? null,
          transferCapability: params.transferCapability ?? null,
          leaseExpiresAt,
        })
        if (rebound) {
          if (live.mediaIncarnation !== incarnation) {
            if (live.cfSessionId) closedCfSessionId = live.cfSessionId
            await CallTransportSessionRepository.closeForEndpoint(client, {
              workspaceId: params.workspaceId,
              callId: params.callId,
              endpointId: live.id,
              exceptIncarnation: incarnation,
            })
          }
          return { endpoint: rebound, closedCfSessionId, supersededEndpointId }
        }
      } else if (!params.takeover) {
        throw new HttpError("An active endpoint already exists for this user", {
          status: 409,
          code: "CALL_ENDPOINT_ACTIVE",
        })
      } else {
        const closed = await CallEndpointRepository.close(client, params.workspaceId, live.id)
        closedCfSessionId = closed?.cfSessionId ?? null
        supersededEndpointId = closed?.id ?? null
      }
    }

    const maxEpoch = await CallEndpointRepository.maxEpochForParticipant(client, params.workspaceId, participant.id)
    const endpoint = await CallEndpointRepository.insert(client, {
      id: callEndpointId(),
      workspaceId: params.workspaceId,
      callId: params.callId,
      participantId: participant.id,
      epoch: maxEpoch + 1,
      mediaIncarnation: incarnation,
      transportCapability: params.transportCapability ?? null,
      transferCapability: params.transferCapability ?? null,
      leaseExpiresAt,
    })
    return { endpoint, closedCfSessionId, supersededEndpointId }
  }

  async leaveCall(
    params: { workspaceId: string; callId: string; userId: string; endpointId: string },
    tx?: PoolClient
  ): Promise<{ call: Call }> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const { call, closedSessionIds } = await withTransaction(tx ?? this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!call) {
        throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      }

      const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      if (!endpoint || endpoint.callId !== params.callId) {
        throw new HttpError("Endpoint not found on this call", { status: 404, code: "CALL_ENDPOINT_NOT_FOUND" })
      }
      const participant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (!participant || endpoint.participantId !== participant.id) {
        throw new HttpError("Endpoint does not belong to this participant", {
          status: 403,
          code: "CALL_NOT_PARTICIPANT",
        })
      }

      const closed = await CallEndpointRepository.close(client, params.workspaceId, params.endpointId)
      await CallParticipantRepository.markLeftIfNoLiveEndpoint(client, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        userId: params.userId,
      })

      const joined = await CallParticipantRepository.countJoined(client, params.workspaceId, params.callId)
      if (joined === 0 && call.status === "active") {
        const ended = await CallRepository.endActiveIfEmpty(client, {
          workspaceId: params.workspaceId,
          id: params.callId,
          reason: "completed",
        })
        if (ended) await this.appendCallEndedForLeave(client, ended)
        const cancelled = await CallInvitationRepository.cancelRingingForCall(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
        })
        await this.settleCancelledRings(client, cancelled)
      } else {
        const cancelled = await CallInvitationRepository.cancelRingingByInviter(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
          inviterUserId: params.userId,
        })
        await this.settleCancelledRings(client, cancelled)
      }

      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      await this.reconcileTransferMembership(client, call, rosterVersion ?? call.rosterVersion + 1)
      await this.emitParticipantsChanged(client, params.workspaceId, call.streamId, params.callId)

      const updated = (await CallRepository.findById(client, params.workspaceId, params.callId)) ?? call
      await this.reconcileTransportPolicyLocked(client, updated, eligibility)
      const transferSessions =
        updated.status === "ended"
          ? await CallTransportSessionRepository.closeAllForCall(client, params.workspaceId, params.callId)
          : []
      const closedSessionIds = [
        closed?.cfSessionId,
        ...transferSessions.map((session) => session.providerSessionId),
      ].filter((id): id is string => Boolean(id))
      return { call: updated, closedSessionIds: [...new Set(closedSessionIds)] }
    })
    if (!tx) {
      for (const sessionId of closedSessionIds) await this.bestEffortCloseSession(sessionId)
    }
    return { call }
  }

  async leaveCallAsUser(
    params: { workspaceId: string; callId: string; userId: string },
    tx?: PoolClient
  ): Promise<{ call: Call }> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const { call, closedSessionIds } = await withTransaction(tx ?? this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!call) {
        throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      }
      if (call.status === "ended") {
        return { call, closedSessionIds: [] as string[] }
      }
      const participant = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.userId
      )
      if (!participant) {
        return { call, closedSessionIds: [] as string[] }
      }

      const closed = await CallEndpointRepository.closeByParticipant(client, params.workspaceId, participant.id)
      await CallParticipantRepository.markLeftIfNoLiveEndpoint(client, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        userId: params.userId,
      })

      const joined = await CallParticipantRepository.countJoined(client, params.workspaceId, params.callId)
      if (joined === 0 && call.status === "active") {
        const ended = await CallRepository.endActiveIfEmpty(client, {
          workspaceId: params.workspaceId,
          id: params.callId,
          reason: "completed",
        })
        if (ended) await this.appendCallEndedForLeave(client, ended)
        const cancelled = await CallInvitationRepository.cancelRingingForCall(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
        })
        await this.settleCancelledRings(client, cancelled)
      } else {
        const cancelled = await CallInvitationRepository.cancelRingingByInviter(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
          inviterUserId: params.userId,
        })
        await this.settleCancelledRings(client, cancelled)
      }

      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      await this.reconcileTransferMembership(client, call, rosterVersion ?? call.rosterVersion + 1)
      await this.emitParticipantsChanged(client, params.workspaceId, call.streamId, params.callId)

      const updated = (await CallRepository.findById(client, params.workspaceId, params.callId)) ?? call
      await this.reconcileTransportPolicyLocked(client, updated, eligibility)
      const transferSessions =
        updated.status === "ended"
          ? await CallTransportSessionRepository.closeAllForCall(client, params.workspaceId, params.callId)
          : []
      const closedSessionIds = [
        ...closed.map((e) => e.cfSessionId),
        ...transferSessions.map((session) => session.providerSessionId),
      ].filter((id): id is string => Boolean(id))
      return { call: updated, closedSessionIds: [...new Set(closedSessionIds)] }
    })
    if (!tx) {
      for (const sessionId of closedSessionIds) await this.bestEffortCloseSession(sessionId)
    }
    return { call }
  }

  async declineInvitation(
    params: { workspaceId: string; invitationId: string; userId: string },
    tx?: PoolClient
  ): Promise<CallInvitation> {
    return withTransaction(tx ?? this.pool, async (client) => {
      const declined = await CallInvitationRepository.decline(client, {
        workspaceId: params.workspaceId,
        id: params.invitationId,
        inviteeUserId: params.userId,
      })
      if (!declined) {
        throw new HttpError("Invitation is not ringing", { status: 409, code: "CALL_INVITATION_NOT_ACTIONABLE" })
      }
      await this.emitSettled(client, declined, "declined")
      return declined
    })
  }

  async cancelInvitation(
    params: { workspaceId: string; invitationId: string; userId: string },
    tx?: PoolClient
  ): Promise<CallInvitation> {
    return withTransaction(tx ?? this.pool, async (client) => {
      const cancelled = await CallInvitationRepository.cancel(client, {
        workspaceId: params.workspaceId,
        id: params.invitationId,
        inviterUserId: params.userId,
      })
      if (!cancelled) {
        throw new HttpError("Invitation is not ringing", { status: 409, code: "CALL_INVITATION_NOT_ACTIONABLE" })
      }
      await this.emitSettled(client, cancelled, "cancelled")
      return cancelled
    })
  }

  private async emitSettled(
    client: PoolClient,
    invitation: CallInvitation,
    outcome: "accepted" | "declined" | "cancelled" | "expired" | "superseded"
  ): Promise<void> {
    const inviter = await UserRepository.findById(client, invitation.workspaceId, invitation.inviterUserId)
    await OutboxRepository.insert(client, "call:invitation_settled", {
      workspaceId: invitation.workspaceId,
      targetUserId: invitation.inviteeUserId,
      attemptId: invitation.id,
      callId: invitation.callId,
      outcome,
      inviterName: inviter?.name ?? null,
      ringedAt: invitation.createdAt.toISOString(),
    })
    callRingOutcomesTotal.inc({ outcome })
  }

  private async settleCancelledRings(client: PoolClient, invitations: CallInvitation[]): Promise<void> {
    for (const invitation of invitations) {
      await this.emitSettled(client, invitation, "cancelled")
    }
  }

  async renewEndpointLease(
    params: { workspaceId: string; endpointId: string; epoch: number },
    tx?: PoolClient
  ): Promise<CallEndpoint | null> {
    return CallEndpointRepository.renewLease(tx ?? this.pool, {
      workspaceId: params.workspaceId,
      id: params.endpointId,
      epoch: params.epoch,
      leaseExpiresAt: new Date(Date.now() + ENDPOINT_LEASE_TTL_MS),
    })
  }

  async markEndpointReconnecting(params: {
    workspaceId: string
    endpointId: string
    epoch: number
    connectionSeq: number
  }): Promise<CallEndpoint | null> {
    return withTransaction(this.pool, async (client) => {
      const existing = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      if (!existing) return null
      await CallRepository.findByIdForUpdate(client, params.workspaceId, existing.callId)
      const endpoint = await CallEndpointRepository.markReconnecting(client, {
        workspaceId: params.workspaceId,
        id: params.endpointId,
        epoch: params.epoch,
        connectionSeq: params.connectionSeq,
      })
      if (endpoint) {
        await CallRepository.bumpRosterVersion(client, params.workspaceId, endpoint.callId)
      }
      return endpoint
    })
  }

  async getStreamActiveCall(params: {
    workspaceId: string
    streamId: string
    userId: string
  }): Promise<StreamActiveCall | null> {
    return withClient(this.pool, async (client) => {
      const call = await CallRepository.findOpenByStream(client, params.workspaceId, params.streamId)
      if (!call) return null
      const roster = await CallParticipantRepository.listRoster(client, params.workspaceId, call.id)
      return {
        callId: call.id,
        mode: call.mode,
        participantCount: roster.length,
        participantUserIds: roster.map((r) => r.userId),
        selfLiveParticipant: roster.some((r) => r.userId === params.userId && r.endpointId !== null),
      }
    })
  }

  async listWorkspaceActiveCalls(params: {
    workspaceId: string
    accessibleStreamIds: string[]
  }): Promise<ActiveCall[]> {
    const rows = await CallRepository.listActiveByStreamIds(this.pool, params.workspaceId, params.accessibleStreamIds)
    return rows.map((row) => ({
      callId: row.callId,
      streamId: row.streamId,
      rootStreamId: row.streamId,
      mode: row.mode,
      participantCount: row.participantCount,
    }))
  }

  async getRosterSnapshot(workspaceId: string, targetCallId: string): Promise<CallRosterSnapshot> {
    return withClient(this.pool, async (client) => {
      const call = await CallRepository.findById(client, workspaceId, targetCallId)
      if (!call) {
        throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      }
      const roster = await CallParticipantRepository.listRoster(client, workspaceId, targetCallId)
      const transfer = await CallTransferRepository.findLatest(client, workspaceId, targetCallId)
      const policy = await CallTransportPolicyRepository.find(client, workspaceId, targetCallId)
      const sessions = transfer
        ? await CallTransportSessionRepository.listByCall(client, workspaceId, targetCallId)
        : []
      const obligations = transfer ? await CallTransferObligationRepository.list(client, workspaceId, transfer.id) : []
      return {
        rosterVersion: call.rosterVersion,
        roster,
        mediaTransport: call.mediaTransport,
        transportGeneration: call.transportGeneration,
        policy: policy
          ? {
              admittedCount: policy.admittedCount,
              desiredTransport: policy.desiredTransport,
              eligibilityDeadline: policy.eligibilityDeadline?.toISOString() ?? null,
              explicitHoldTarget: policy.explicitHoldTarget,
              latestReason: policy.latestReason,
            }
          : null,
        transfer: transfer
          ? {
              id: transfer.id,
              version: transfer.version,
              source: { generation: transfer.sourceGeneration, transport: transfer.sourceTransport },
              target: { generation: transfer.targetGeneration, transport: transfer.targetTransport },
              membershipRevision: transfer.membershipRevision,
              phase: transfer.phase,
              cause: transfer.cause,
              actor: transfer.actor ?? undefined,
              failureCode: transfer.failureCode,
              recoveryCode: transfer.recoveryCode,
              sessions: sessions.map((item) => ({
                id: item.id,
                endpointId: item.endpointId,
                endpointEpoch: item.endpointEpoch,
                mediaIncarnation: item.mediaIncarnation,
                generation: item.transportGeneration,
                transport: item.mediaTransport,
                status: item.status,
                providerSessionId: item.providerSessionId,
                publicationRevision: item.publicationRevision,
                publishedTracks: item.publishedTracks,
              })),
              obligations: obligations.map((item) => ({
                endpointId: item.endpointId,
                endpointEpoch: item.endpointEpoch,
                mediaIncarnation: item.mediaIncarnation,
                membershipRevision: item.membershipRevision,
                trackRevision: item.trackRevision,
                expectedPublications:
                  item.expectedPublications as CallTransportTransfer["obligations"][number]["expectedPublications"],
                readyPublications:
                  item.readyPublications as CallTransportTransfer["obligations"][number]["readyPublications"],
                ownPublicationsReady: item.ownPublicationsReady,
                switched: item.switched,
                sourceReleased: item.sourceReleased,
                restoredToSource: item.restoredToSource,
              })),
            }
          : null,
      }
    })
  }

  async setEndpointMediaState(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    mediaState: MediaState
  }): Promise<CallRosterSnapshot> {
    return withTransaction(this.pool, async (client) => {
      await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      const { endpoint, call } = await this.loadFencedEndpoint(client, params)
      if (params.mediaState.cameraOn === true && call.mode === "audio_only") {
        throw new HttpError("Camera is not allowed on an audio-only call", {
          status: 409,
          code: "CALL_CAMERA_NOT_ALLOWED",
        })
      }
      const merged: MediaState = { ...endpoint.mediaState, ...params.mediaState }
      const updated = await CallEndpointRepository.setMediaState(client, {
        workspaceId: params.workspaceId,
        id: endpoint.id,
        mediaIncarnation: params.mediaIncarnation,
        mediaState: merged,
      })
      if (!updated) {
        throw new HttpError("Endpoint is no longer live", { status: 409, code: "CALL_ENDPOINT_NOT_LIVE" })
      }
      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      if (endpoint.mediaState.muted !== updated.mediaState.muted) {
        await this.reconcileTransferMute(client, call, updated)
      }
      const roster = await CallParticipantRepository.listRoster(client, params.workspaceId, params.callId)
      return {
        rosterVersion: rosterVersion ?? call.rosterVersion,
        roster,
        mediaTransport: call.mediaTransport,
        transportGeneration: call.transportGeneration,
      }
    })
  }

  async createEndpointCfSession(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
    sessionId?: string | null
  }): Promise<{ cfSessionId: string; sessionDescription?: SessionDescription; idempotent: boolean }> {
    const cf = this.requireCloudflare()
    const { endpoint, call } = await this.fenceEndpoint(params)
    const transportSession = await this.resolveSfuSession(params, endpoint, call)
    if (
      params.sessionId &&
      transportSession.providerSessionId &&
      params.sessionId !== transportSession.providerSessionId
    ) {
      throw new HttpError("SFU session is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    }
    if (transportSession.providerSessionId) {
      return { cfSessionId: transportSession.providerSessionId, idempotent: true }
    }

    const sessionStartedAt = Date.now()
    let created: Awaited<ReturnType<RealtimeMediaApi["createSession"]>>
    try {
      created = await this.cfCall(() => cf.createSession(), "session_create")
    } catch (err) {
      callCfSessionCreateTotal.inc({ status: "error" })
      throw err
    }
    const sessionCreatedAt = Date.now()
    callCfSessionCreateTotal.inc({ status: "success" })
    callCfSessionCreateDuration.observe((sessionCreatedAt - sessionStartedAt) / 1000)
    if (endpoint.connectionSeq === 0) {
      callTimeToJoinSeconds.observe(Math.max(0, sessionCreatedAt - endpoint.createdAt.getTime()) / 1000)
    }

    let bound: CallTransportSessionRow | CallEndpoint | null
    try {
      bound =
        params.generation == null
          ? await CallEndpointRepository.setCfSessionIfUnset(this.pool, {
              workspaceId: params.workspaceId,
              id: params.endpointId,
              mediaIncarnation: params.mediaIncarnation,
              cfSessionId: created.sessionId,
            })
          : await CallTransportSessionRepository.bindProviderSession(this.pool, {
              workspaceId: params.workspaceId,
              id: transportSession.id,
              endpointEpoch: endpoint.epoch,
              mediaIncarnation: params.mediaIncarnation,
              generation: transportSession.transportGeneration,
              version: transportSession.version,
              providerSessionId: created.sessionId,
            })
    } catch (err) {
      await this.bestEffortCloseSession(created.sessionId)
      throw err
    }
    if (bound) {
      return { cfSessionId: created.sessionId, sessionDescription: created.sessionDescription, idempotent: false }
    }

    await this.bestEffortCloseSession(created.sessionId)
    if (params.generation == null) {
      const current = await CallEndpointRepository.findById(this.pool, params.workspaceId, params.endpointId)
      if (current?.cfSessionId && current.mediaIncarnation === params.mediaIncarnation) {
        return { cfSessionId: current.cfSessionId, idempotent: true }
      }
    } else {
      const current = await CallTransportSessionRepository.find(this.pool, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        endpointId: params.endpointId,
        generation: transportSession.transportGeneration,
      })
      if (current?.providerSessionId && current.mediaIncarnation === params.mediaIncarnation) {
        return { cfSessionId: current.providerSessionId, idempotent: true }
      }
    }
    throw new HttpError("Endpoint incarnation is stale", { status: 409, code: "CALL_STALE_INCARNATION" })
  }

  async publishTracks(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
    sessionId?: string | null
    sdp: SessionDescription
    tracks: Array<{ kind: PublishedTrack["kind"]; mid: string; trackName: string }>
  }): Promise<{ cf: TracksResult; snapshot: CallRosterSnapshot }> {
    const cf = this.requireCloudflare()
    const { endpoint, call } = await this.fenceEndpoint(params)
    if (call.mode === "audio_only" && params.tracks.some((t) => t.kind === "camera")) {
      throw new HttpError("Camera is not allowed on an audio-only call", {
        status: 409,
        code: "CALL_CAMERA_NOT_ALLOWED",
      })
    }
    const transportSession = await this.resolveSfuSession(params, endpoint, call)
    if (params.sessionId && params.sessionId !== transportSession.providerSessionId)
      throw new HttpError("SFU session is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    const cfSessionId = this.requireTransportSessionId(transportSession)

    const localTracks: LocalTrackRequest[] = params.tracks.map((t) => ({
      location: "local",
      trackName: t.trackName,
      mid: t.mid,
    }))
    const cfResult = await this.cfCall(
      () => cf.addLocalTracks(cfSessionId, { sdp: params.sdp, tracks: localTracks }),
      "publish_tracks"
    )

    const failedTracks = cfResult.tracks.filter((t) => t.errorCode)
    if (failedTracks.length > 0) {
      callCfErrorsTotal.inc({ operation: "publish_tracks", cf_code: failedTracks[0].errorCode ?? "unknown" })
      throw new HttpError("Calls media provider error", {
        status: 502,
        code: "CALL_MEDIA_PROVIDER_ERROR",
        details: {
          tracks: failedTracks.map((t) => ({
            trackName: t.trackName,
            errorCode: t.errorCode,
            errorDescription: t.errorDescription,
          })),
        },
      })
    }

    logger.info(
      {
        callId: params.callId,
        endpointId: params.endpointId,
        kinds: params.tracks.map((t) => t.kind),
        offer: summarizeSdpMSections(params.sdp.sdp),
        answer: summarizeSdpMSections(cfResult.sessionDescription?.sdp),
      },
      "CF publish negotiated"
    )
    if (params.tracks.some((t) => t.kind === "camera")) {
      logger.info(
        {
          callId: params.callId,
          endpointId: params.endpointId,
          offerSdp: params.sdp.sdp,
          answerSdp: cfResult.sessionDescription?.sdp,
        },
        "CF camera publish SDP"
      )
    }

    const declared: PublishedTrack[] = params.tracks.map((t) => ({ kind: t.kind, trackName: t.trackName }))
    const declaredKinds = new Set(declared.map((t) => t.kind))
    const snapshot = await this.mutateRegistry(params, (current) => [
      ...current.filter((t) => !declaredKinds.has(t.kind)),
      ...declared,
    ])
    return { cf: cfResult, snapshot }
  }

  private async mutateRegistry(
    params: { workspaceId: string; callId: string; endpointId: string; mediaIncarnation: string; generation?: number },
    mutate: (current: PublishedTrack[]) => PublishedTrack[]
  ): Promise<CallRosterSnapshot> {
    return withTransaction(this.pool, async (client) => {
      await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      const current = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
      const call = await CallRepository.findById(client, params.workspaceId, params.callId)
      if (!call) throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      const generation = params.generation ?? call.transportGeneration
      const targetSession =
        params.generation == null
          ? null
          : await CallTransportSessionRepository.find(client, {
              workspaceId: params.workspaceId,
              callId: params.callId,
              endpointId: params.endpointId,
              generation,
            })
      if (params.generation != null && !targetSession) {
        throw new HttpError("SFU generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
      }
      const base =
        targetSession?.publishedTracks ??
        (current?.mediaIncarnation === params.mediaIncarnation ? current.publishedTracks : [])
      const tracks =
        params.generation == null
          ? mutate(base)
          : mutate(base).map((track) => ({ ...track, transportGeneration: generation }))
      const updated = targetSession
        ? await CallTransportSessionRepository.setPublications(client, {
            workspaceId: params.workspaceId,
            id: targetSession.id,
            endpointEpoch: targetSession.endpointEpoch,
            mediaIncarnation: params.mediaIncarnation,
            generation,
            revision: targetSession.publicationRevision + 1,
            tracks,
          })
        : await CallEndpointRepository.setPublishedTracks(client, {
            workspaceId: params.workspaceId,
            id: params.endpointId,
            mediaIncarnation: params.mediaIncarnation,
            publishedTracks: tracks,
          })
      if (!updated) {
        throw new HttpError("Endpoint is no longer live", { status: 409, code: "CALL_ENDPOINT_NOT_LIVE" })
      }
      if (targetSession && generation === call.transportGeneration) {
        await CallTransportSessionRepository.projectGenerationToEndpoints(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
          generation,
        })
      }
      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      if (current)
        await this.reconcileTransferPublications(client, call, current, base, tracks, updated.publicationRevision)
      const roster = await CallParticipantRepository.listRoster(client, params.workspaceId, params.callId)
      return {
        rosterVersion: rosterVersion ?? call.rosterVersion,
        roster,
        mediaTransport: call.mediaTransport,
        transportGeneration: call.transportGeneration,
      }
    })
  }

  async pullTracks(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
    sessionId?: string | null
    tracks: RemoteTrackRequest[]
  }): Promise<{ cf: TracksResult }> {
    const cf = this.requireCloudflare()
    const { endpoint, call } = await this.fenceEndpoint(params)
    const transportSession = await this.resolveSfuSession(params, endpoint, call)
    if (params.sessionId && params.sessionId !== transportSession.providerSessionId)
      throw new HttpError("SFU session is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    const cfSessionId = this.requireTransportSessionId(transportSession)
    await this.assertPullableRefs(params.workspaceId, params.callId, endpoint, params.tracks, params.generation)
    const cfResult = await this.cfCall(() => cf.pullRemoteTracks(cfSessionId, { tracks: params.tracks }), "pull_tracks")
    logger.info(
      {
        callId: params.callId,
        endpointId: params.endpointId,
        trackNames: params.tracks.map((t) => t.trackName),
        offer: summarizeSdpMSections(cfResult.sessionDescription?.sdp),
      },
      "CF pull negotiated"
    )
    return { cf: cfResult }
  }

  private async assertPullableRefs(
    workspaceId: string,
    targetCallId: string,
    self: CallEndpoint,
    tracks: RemoteTrackRequest[],
    generation?: number
  ): Promise<void> {
    const allowed = new Set<string>()
    if (generation == null) {
      const live = await CallEndpointRepository.listLiveByCall(this.pool, workspaceId, targetCallId)
      for (const endpoint of live) {
        if (endpoint.id === self.id || !endpoint.cfSessionId) continue
        for (const track of endpoint.publishedTracks) allowed.add(pullRefKey(endpoint.cfSessionId, track.trackName))
      }
    } else {
      const sessions = await CallTransportSessionRepository.listByCall(this.pool, workspaceId, targetCallId)
      for (const mediaSession of sessions) {
        if (
          mediaSession.endpointId === self.id ||
          mediaSession.transportGeneration !== generation ||
          mediaSession.mediaTransport !== "sfu" ||
          !mediaSession.providerSessionId ||
          mediaSession.status === "closed"
        )
          continue
        for (const track of mediaSession.publishedTracks)
          allowed.add(pullRefKey(mediaSession.providerSessionId, track.trackName))
      }
    }
    for (const ref of tracks) {
      if (!allowed.has(pullRefKey(ref.sessionId, ref.trackName))) {
        throw new HttpError("Track is not pullable on this call", { status: 403, code: "CALL_PULL_FORBIDDEN" })
      }
    }
  }

  async renegotiate(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
    sessionId?: string | null
    sdp: SessionDescription
  }): Promise<{ cf: RenegotiateResult }> {
    const cf = this.requireCloudflare()
    const { endpoint, call } = await this.fenceEndpoint(params)
    const transportSession = await this.resolveSfuSession(params, endpoint, call)
    if (params.sessionId && params.sessionId !== transportSession.providerSessionId)
      throw new HttpError("SFU session is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    const cfSessionId = this.requireTransportSessionId(transportSession)
    const cfResult = await this.cfCall(() => cf.renegotiateSession(cfSessionId, params.sdp), "renegotiate")
    return { cf: cfResult }
  }

  async closeTracks(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
    generation?: number
    sessionId?: string | null
    mids: string[]
    unpublishKinds?: Array<PublishedTrack["kind"]>
    sdp?: SessionDescription
    reason?: string
  }): Promise<{ cf: CloseTracksResult | null; snapshot?: CallRosterSnapshot }> {
    const cf = this.requireCloudflare()
    const { endpoint, call } = await this.fenceEndpoint(params)
    const transportSession = await this.resolveSfuSession(params, endpoint, call)
    if (params.sessionId && params.sessionId !== transportSession.providerSessionId)
      throw new HttpError("SFU session is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    const cfSessionId = this.requireTransportSessionId(transportSession)
    if (params.reason) {
      logger.warn(
        { callId: params.callId, endpointId: params.endpointId, kinds: params.unpublishKinds, reason: params.reason },
        "Client reported a local failure on unpublish"
      )
    }

    let snapshot: CallRosterSnapshot | undefined
    if (params.unpublishKinds && params.unpublishKinds.length > 0) {
      const remove = new Set(params.unpublishKinds)
      snapshot = await this.mutateRegistry(params, (current) => current.filter((t) => !remove.has(t.kind)))
    }

    if (params.mids.length === 0) return { cf: null, snapshot }
    let cfResult: CloseTracksResult | null = null
    try {
      cfResult = await this.cfCall(
        () => cf.closeTracks(cfSessionId, { mids: params.mids, force: false, sdp: params.sdp }),
        "close_tracks"
      )
    } catch (err) {
      const unpublishing = (params.unpublishKinds?.length ?? 0) > 0
      if (!unpublishing || !(err instanceof HttpError) || err.code !== "CALL_MEDIA_PROVIDER_ERROR") throw err
      logger.warn(
        { err, callId: params.callId, endpointId: params.endpointId, mids: params.mids },
        "CF close failed on unpublish; registry already pruned"
      )
    }
    return { cf: cfResult, snapshot }
  }

  private async cfCall<T>(fn: () => Promise<T>, operation: CfOperation): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof CloudflareRealtimeError) {
        callCfErrorsTotal.inc({ operation, cf_code: err.code })
        const status = err.code === "CF_TIMEOUT" ? 504 : 502
        throw new HttpError("Calls media provider error", {
          status,
          code: "CALL_MEDIA_PROVIDER_ERROR",
          details: { cfCode: err.code, cfErrorCode: err.cfErrorCode, cfErrorDescription: err.cfErrorDescription },
        })
      }
      throw err
    }
  }

  private async resolveSfuSession(
    params: { workspaceId: string; callId: string; endpointId: string; mediaIncarnation: string; generation?: number },
    endpoint: CallEndpoint,
    call: Call
  ): Promise<CallTransportSessionRow> {
    const generation = params.generation ?? call.transportGeneration
    if (params.generation == null) {
      return {
        id: `legacy:${endpoint.id}`,
        workspaceId: params.workspaceId,
        callId: params.callId,
        endpointId: endpoint.id,
        endpointEpoch: endpoint.epoch,
        mediaIncarnation: params.mediaIncarnation,
        transportGeneration: generation,
        mediaTransport: "sfu",
        status: "active",
        providerSessionId: endpoint.cfSessionId,
        publicationRevision: endpoint.publicationRevision,
        publishedTracks: endpoint.publishedTracks,
        failureCode: null,
        version: 1,
      }
    }
    let mediaSession = await CallTransportSessionRepository.find(this.pool, {
      workspaceId: params.workspaceId,
      callId: params.callId,
      endpointId: params.endpointId,
      generation,
    })
    if (!mediaSession && generation === call.transportGeneration && call.mediaTransport === "sfu") {
      mediaSession = await withTransaction(this.pool, async (client) => {
        const lockedCall = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
        const current = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
        if (
          !lockedCall ||
          lockedCall.transportGeneration !== generation ||
          lockedCall.mediaTransport !== "sfu" ||
          !current ||
          current.epoch !== endpoint.epoch ||
          current.mediaIncarnation !== params.mediaIncarnation
        ) {
          return null
        }
        const existing = await CallTransportSessionRepository.find(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
          endpointId: params.endpointId,
          generation,
        })
        return (
          existing ??
          CallTransportSessionRepository.insert(client, {
            id: callTransportSessionId(),
            workspaceId: params.workspaceId,
            callId: params.callId,
            endpointId: params.endpointId,
            endpointEpoch: current.epoch,
            mediaIncarnation: params.mediaIncarnation,
            transportGeneration: generation,
            mediaTransport: "sfu",
            status: "active",
            providerSessionId: current.cfSessionId,
            publicationRevision: current.publicationRevision,
            publishedTracks: current.publishedTracks,
          })
        )
      })
    }
    if (
      !mediaSession ||
      mediaSession.mediaTransport !== "sfu" ||
      mediaSession.endpointEpoch !== endpoint.epoch ||
      mediaSession.mediaIncarnation !== params.mediaIncarnation ||
      mediaSession.status === "closed"
    ) {
      throw new HttpError("SFU generation is stale", { status: 409, code: "CALL_STALE_GENERATION" })
    }
    return mediaSession
  }

  private requireTransportSessionId(mediaSession: CallTransportSessionRow): string {
    if (!mediaSession.providerSessionId) {
      throw new HttpError("Endpoint has no CF session yet", { status: 409, code: "CALL_NO_CF_SESSION" })
    }
    return mediaSession.providerSessionId
  }

  private async bestEffortCloseSession(sessionId: string): Promise<void> {
    if (!this.cloudflare) return
    try {
      await this.cloudflare.closeSession(sessionId)
    } catch (err) {
      logger.warn({ err, sessionId }, "Best-effort CF session close failed")
    }
  }

  private async fenceEndpoint(params: {
    workspaceId: string
    callId: string
    userId: string
    endpointId: string
    mediaIncarnation: string
  }): Promise<{ endpoint: CallEndpoint; call: Call }> {
    return withClient(this.pool, (client) => this.loadFencedEndpoint(client, params))
  }

  private async loadFencedEndpoint(
    client: PoolClient,
    params: { workspaceId: string; callId: string; userId: string; endpointId: string; mediaIncarnation: string }
  ): Promise<{ endpoint: CallEndpoint; call: Call }> {
    const call = await CallRepository.findById(client, params.workspaceId, params.callId)
    if (!call) {
      throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
    }
    const endpoint = await CallEndpointRepository.findById(client, params.workspaceId, params.endpointId)
    if (!endpoint || endpoint.callId !== params.callId) {
      throw new HttpError("Endpoint not found on this call", { status: 404, code: "CALL_ENDPOINT_NOT_FOUND" })
    }
    const participant = await CallParticipantRepository.findByUser(
      client,
      params.workspaceId,
      params.callId,
      params.userId
    )
    if (!participant || endpoint.participantId !== participant.id) {
      throw new HttpError("Endpoint does not belong to this participant", {
        status: 403,
        code: "CALL_NOT_PARTICIPANT",
      })
    }
    if (endpoint.status === "closed") {
      throw new HttpError("Endpoint is no longer live", { status: 409, code: "CALL_ENDPOINT_NOT_LIVE" })
    }
    if (endpoint.mediaIncarnation !== params.mediaIncarnation) {
      throw new HttpError("Endpoint incarnation is stale", { status: 409, code: "CALL_STALE_INCARNATION" })
    }
    return { endpoint, call }
  }

  async removeParticipant(
    params: { workspaceId: string; callId: string; byUserId: string; targetUserId: string },
    tx?: PoolClient
  ): Promise<CallParticipant> {
    const eligibility = await this.resolveP2pEligibility(params.workspaceId)
    const { removed, closedSessionIds } = await withTransaction(tx ?? this.pool, async (client) => {
      const call = await CallRepository.findByIdForUpdate(client, params.workspaceId, params.callId)
      if (!call) {
        throw new HttpError("Call not found", { status: 404, code: "CALL_NOT_FOUND" })
      }

      const remover = await CallParticipantRepository.findByUser(
        client,
        params.workspaceId,
        params.callId,
        params.byUserId
      )
      if (!remover || remover.status !== "joined") {
        throw new HttpError("Only a joined participant can remove others", {
          status: 403,
          code: "CALL_NOT_PARTICIPANT",
        })
      }

      const removed = await CallParticipantRepository.remove(client, {
        workspaceId: params.workspaceId,
        callId: params.callId,
        targetUserId: params.targetUserId,
        removedBy: params.byUserId,
      })
      if (!removed) {
        throw new HttpError("Participant not found", { status: 404, code: "CALL_PARTICIPANT_NOT_FOUND" })
      }

      const closedEndpoints = await CallEndpointRepository.closeByParticipant(client, params.workspaceId, removed.id)

      const joined = await CallParticipantRepository.countJoined(client, params.workspaceId, params.callId)
      if (joined === 0 && call.status === "active") {
        await CallRepository.enterGraceIfEmpty(client, {
          workspaceId: params.workspaceId,
          id: params.callId,
          graceDeadline: new Date(Date.now() + this.emptyGraceMs),
          reason: "completed",
        })
        const cancelled = await CallInvitationRepository.cancelRingingForCall(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
        })
        await this.settleCancelledRings(client, cancelled)
      } else {
        const cancelled = await CallInvitationRepository.cancelRingingByInviter(client, {
          workspaceId: params.workspaceId,
          callId: params.callId,
          inviterUserId: params.targetUserId,
        })
        await this.settleCancelledRings(client, cancelled)
      }

      const rosterVersion = await CallRepository.bumpRosterVersion(client, params.workspaceId, params.callId)
      await this.reconcileTransferMembership(client, call, rosterVersion ?? call.rosterVersion + 1)
      const updated = (await CallRepository.findById(client, params.workspaceId, params.callId)) ?? call
      await this.reconcileTransportPolicyLocked(client, updated, eligibility)
      await this.emitParticipantsChanged(client, params.workspaceId, call.streamId, params.callId)

      const closedSessionIds = closedEndpoints.map((e) => e.cfSessionId).filter((id): id is string => !!id)
      return { removed, closedSessionIds }
    })
    if (!tx) {
      for (const sessionId of closedSessionIds) await this.bestEffortCloseSession(sessionId)
    }
    return removed
  }

  async expireStaleRings(now: Date = new Date()): Promise<{ expired: number }> {
    return withTransaction(this.pool, async (client) => {
      const expired = await CallInvitationRepository.expireStaleRings(client, now)
      for (const invitation of expired) {
        await this.emitSettled(client, invitation, "expired")
        await this.recordMissedCall(client, invitation)
      }
      return { expired: expired.length }
    })
  }

  private async recordMissedCall(client: PoolClient, invitation: CallInvitation): Promise<void> {
    const call = await CallRepository.findById(client, invitation.workspaceId, invitation.callId)
    if (!call) return
    const inviter = await UserRepository.findById(client, invitation.workspaceId, invitation.inviterUserId)
    const stream = await StreamRepository.findById(client, call.workspaceId, call.streamId)
    const context = {
      authorName: inviter?.name ?? null,
      streamName: stream?.displayName ?? stream?.slug ?? null,
      callId: invitation.callId,
      mode: call.mode,
    }
    const activity = await ActivityRepository.insert(client, {
      workspaceId: invitation.workspaceId,
      userId: invitation.inviteeUserId,
      activityType: ActivityTypes.MISSED_CALL,
      streamId: call.streamId,
      messageId: null,
      actorId: invitation.inviterUserId,
      actorType: AuthorTypes.USER,
      context,
    })
    if (!activity) return
    await insertActivityCreatedEvents(client, [activity])
  }

  async reapLapsedEndpoints(
    now: Date = new Date()
  ): Promise<{ endpoints: number; participants: number; calls: number }> {
    const eligibilityByWorkspace = new Map<string, CallP2pEligibility>()
    for (const workspaceId of await CallEndpointRepository.findLapsedWorkspaceIds(this.pool, now)) {
      eligibilityByWorkspace.set(workspaceId, await this.resolveP2pEligibility(workspaceId))
    }
    const { closedSessionIds, result } = await withTransaction(this.pool, async (client) => {
      const lapsedCalls = await CallEndpointRepository.findLapsedCallIds(client, now)
      if (lapsedCalls.length === 0) {
        return { closedSessionIds: [] as string[], result: { endpoints: 0, participants: 0, calls: 0 } }
      }

      await CallRepository.lockForUpdateInOrder(client, lapsedCalls)

      const closed = await CallEndpointRepository.reapLapsed(client, now, lapsedCalls)
      if (closed.length === 0) {
        return { closedSessionIds: [] as string[], result: { endpoints: 0, participants: 0, calls: 0 } }
      }

      const participantRefs = [
        ...new Map(
          closed.map((e) => [
            `${e.workspaceId}:${e.participantId}`,
            { workspaceId: e.workspaceId, participantId: e.participantId },
          ])
        ).values(),
      ]
      const left = await CallParticipantRepository.markLeftWhereNoLiveEndpoint(client, participantRefs)

      const callRefs = [
        ...new Map(
          closed.map((e) => [`${e.workspaceId}:${e.callId}`, { workspaceId: e.workspaceId, callId: e.callId }])
        ).values(),
      ]
      const graced = await CallRepository.enterGraceIfEmptyBatch(client, {
        refs: callRefs,
        graceDeadline: new Date(now.getTime() + this.emptyGraceMs),
      })

      const cancelledRings = await CallInvitationRepository.cancelRingingForCalls(
        client,
        graced.map((c) => ({ workspaceId: c.workspaceId, callId: c.id }))
      )
      await this.settleCancelledRings(client, cancelledRings)

      await CallRepository.bumpRosterVersionBatch(client, callRefs)

      for (const { workspaceId, callId } of callRefs) {
        const touched = await CallRepository.findById(client, workspaceId, callId)
        if (touched) {
          await this.reconcileTransferMembership(client, touched, touched.rosterVersion)
          const eligibility = eligibilityByWorkspace.get(workspaceId)
          if (eligibility) await this.reconcileTransportPolicyLocked(client, touched, eligibility, now)
          await this.emitParticipantsChanged(client, workspaceId, touched.streamId, callId)
        }
      }

      const closedSessionIds = closed.map((e) => e.cfSessionId).filter((id): id is string => !!id)
      return {
        closedSessionIds,
        result: { endpoints: closed.length, participants: left.length, calls: graced.length },
      }
    })

    for (const sessionId of closedSessionIds) {
      await this.bestEffortCloseSession(sessionId)
    }
    return result
  }

  async endGraceExpiredCalls(now: Date = new Date()): Promise<{ ended: number }> {
    const { endedCount, providerSessionIds } = await withTransaction(this.pool, async (client) => {
      const ended = await CallRepository.endGraceExpired(client, now)
      const cancelledRings = await CallInvitationRepository.cancelRingingForCalls(
        client,
        ended.map((c) => ({ workspaceId: c.workspaceId, callId: c.id }))
      )
      await this.settleCancelledRings(client, cancelledRings)

      await this.appendCallsEnded(client, ended)
      const closedSessions = (
        await Promise.all(
          ended.map((call) => CallTransportSessionRepository.closeAllForCall(client, call.workspaceId, call.id))
        )
      ).flat()
      return {
        endedCount: ended.length,
        providerSessionIds: [
          ...new Set(
            closedSessions.flatMap((session) => (session.providerSessionId ? [session.providerSessionId] : []))
          ),
        ],
      }
    })
    for (const sessionId of providerSessionIds) await this.bestEffortCloseSession(sessionId)
    return { ended: endedCount }
  }

  private async appendCallsEnded(client: PoolClient, calls: Call[]): Promise<void> {
    if (calls.length === 0) return

    const callsByWorkspace = new Map<string, Call[]>()
    for (const call of calls) {
      const group = callsByWorkspace.get(call.workspaceId)
      if (group) group.push(call)
      else callsByWorkspace.set(call.workspaceId, [call])
    }
    const participantUserIdsByCall = new Map<string, string[]>()
    const streamByWorkspaceStream = new Map<string, Stream>()
    const memberUserIdsByWorkspaceStream = new Map<string, string[]>()
    for (const [workspaceId, workspaceCalls] of callsByWorkspace) {
      const partial = await CallParticipantRepository.listUserIdsByCall(
        client,
        workspaceId,
        workspaceCalls.map((c) => c.id)
      )
      for (const [callId, userIds] of partial) participantUserIdsByCall.set(callId, userIds)
      const streamIds = [...new Set(workspaceCalls.map((c) => c.streamId))]
      const workspaceStreams = await StreamRepository.findByIds(client, workspaceId, streamIds)
      for (const stream of workspaceStreams) streamByWorkspaceStream.set(`${workspaceId}:${stream.id}`, stream)
      for (const member of await StreamMemberRepository.list(client, workspaceId, { streamIds })) {
        const key = `${workspaceId}:${member.streamId}`
        const ids = memberUserIdsByWorkspaceStream.get(key)
        if (ids) ids.push(member.memberId)
        else memberUserIdsByWorkspaceStream.set(key, [member.memberId])
      }
    }

    for (const call of calls) {
      const stream = streamByWorkspaceStream.get(`${call.workspaceId}:${call.streamId}`)
      if (!stream) continue
      await this.appendCallEnded(client, call, {
        streamVisibility: stream.visibility,
        participantUserIds: participantUserIdsByCall.get(call.id) ?? [],
        memberUserIds: memberUserIdsByWorkspaceStream.get(`${call.workspaceId}:${call.streamId}`) ?? [],
      })
    }
  }

  private async appendCallStarted(
    client: PoolClient,
    args: { call: Call; streamId: string; streamVisibility: Visibility; startedBy: string }
  ): Promise<string> {
    const payload: CallStartedEventPayload = {
      callId: args.call.id,
      mode: args.call.mode,
      startedBy: args.startedBy,
      startedAt: args.call.startedAt.toISOString(),
    }
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: args.call.workspaceId,
      streamId: args.streamId,
      eventType: "call_started",
      payload,
      actorId: args.startedBy,
      actorType: AuthorTypes.USER,
    })
    const memberUserIds = await this.listStreamMemberUserIds(client, args.call.workspaceId, args.streamId)
    await OutboxRepository.insert(client, "stream:call_started", {
      workspaceId: args.call.workspaceId,
      streamId: args.streamId,
      event,
      callId: args.call.id,
      streamVisibility: args.streamVisibility,
      memberUserIds,
    })
    return event.id
  }

  private async appendCallEndedForLeave(client: PoolClient, call: Call): Promise<void> {
    const stream = await StreamRepository.findById(client, call.workspaceId, call.streamId)
    if (!stream) return
    const participantUserIdsByCall = await CallParticipantRepository.listUserIdsByCall(client, call.workspaceId, [
      call.id,
    ])
    const memberUserIds = await this.listStreamMemberUserIds(client, call.workspaceId, call.streamId)
    await this.appendCallEnded(client, call, {
      streamVisibility: stream.visibility,
      participantUserIds: participantUserIdsByCall.get(call.id) ?? [],
      memberUserIds,
    })
  }

  private async appendCallEnded(
    client: PoolClient,
    call: Call,
    ctx: { streamVisibility: Visibility; participantUserIds: string[]; memberUserIds: string[] }
  ): Promise<void> {
    const endedAt = call.endedAt ?? new Date()
    const payload: CallEndedEventPayload = {
      callId: call.id,
      durationMs: Math.max(0, endedAt.getTime() - call.startedAt.getTime()),
      participantUserIds: ctx.participantUserIds,
      endedReason: call.endedReason ?? "completed",
    }
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: call.workspaceId,
      streamId: call.streamId,
      eventType: "call_ended",
      payload,
      actorType: AuthorTypes.SYSTEM,
    })
    await OutboxRepository.insert(client, "stream:call_ended", {
      workspaceId: call.workspaceId,
      streamId: call.streamId,
      event,
      callId: call.id,
      streamVisibility: ctx.streamVisibility,
      memberUserIds: ctx.memberUserIds,
    })
    callEndedTotal.inc({ reason: payload.endedReason })
  }

  private async emitParticipantsChanged(
    client: PoolClient,
    workspaceId: string,
    streamId: string,
    targetCallId: string
  ): Promise<void> {
    const roster = await CallParticipantRepository.listRoster(client, workspaceId, targetCallId)
    const participantUserIds = roster.map((r) => r.userId)
    await OutboxRepository.insert(client, "call:participants_changed", {
      workspaceId,
      streamId,
      callId: targetCallId,
      participantCount: participantUserIds.length,
      participantUserIds,
    })
  }

  private async listStreamMemberUserIds(client: PoolClient, workspaceId: string, streamId: string): Promise<string[]> {
    const members = await StreamMemberRepository.list(client, workspaceId, { streamId })
    return members.map((m) => m.memberId)
  }

  private async admitParticipant(
    client: PoolClient,
    params: { call: Call; userId: string; invitedBy: string | null }
  ): Promise<CallParticipant> {
    const participant = await CallParticipantRepository.admit(client, {
      id: callParticipantId(),
      workspaceId: params.call.workspaceId,
      callId: params.call.id,
      userId: params.userId,
      invitedBy: params.invitedBy,
    })
    if (!participant) {
      throw new HttpError("Removed from this call", { status: 403, code: "CALL_PARTICIPANT_REMOVED" })
    }
    return participant
  }

  private async findDmPeer(
    client: PoolClient,
    workspaceId: string,
    streamId: string,
    userId: string
  ): Promise<string | null> {
    const members = await StreamMemberRepository.list(client, workspaceId, { streamId })
    const peer = members.find((m) => m.memberId !== userId)
    return peer?.memberId ?? null
  }
}
