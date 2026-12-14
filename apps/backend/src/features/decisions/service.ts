import { randomBytes } from "crypto"
import type { Pool } from "pg"
import { hashApiKey } from "@threahq/backend-common"
import type { Querier } from "../../db"
import { withTransaction } from "../../db"
import { HttpError, isUniqueViolation } from "../../lib/errors"
import { decisionRequestId, eventId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import {
  AgentApprovalOptionIds,
  AgentApprovalStatuses,
  AuthorTypes,
  BotTypes,
  DecisionRequestStatuses,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  StreamTypes,
  type AgentApprovalCard,
  type AgentApprovalStatus,
  type AuthorType,
  type DecisionOption,
  type DecisionOptionTone,
  type DecisionRequestedEventPayload,
  type DecisionResolution,
  type DecisionResolvedEventPayload,
  type EnclaveStreamEnvelope,
} from "@threahq/types"
import { BotInvocationRepository, BotRuntimeSessionLinkRepository } from "../bot-runtimes"
import { E2eStreamsRepository } from "../e2e-streams"
import { BotRepository } from "../public-api"
import { checkStreamAccess, StreamEventRepository, StreamRepository } from "../streams"
import { UserApiKeyRepository } from "../user-api-keys"
import { AgentApprovalRepository, type AgentApprovalBinding } from "./agent-approval-repository"
import { AGENT_APPROVAL_CAPABILITY_TTL_MS, AGENT_APPROVAL_REQUEST_TTL_MS } from "./config"
import { DecisionRequestRepository, serializeDecisionRequest, type DecisionRequestRecord } from "./repository"

const AGENT_APPROVAL_TOKEN_PREFIX = "threa_ap_"
const AGENT_APPROVAL_TOKEN_BYTES = 32

export interface RequestAgentApprovalParams extends AgentApprovalBinding {
  userId: string
  // Called only when no identical request is already pending, so a duplicate never pays for building the card.
  buildCard: () => Promise<{ title: string; approval: AgentApprovalCard }>
}

export interface AgentApprovalView {
  id: string
  operationId: string
  status: AgentApprovalStatus
  expiresAt: Date | null
  note: string | null
  token?: string
}

export interface AgentApprovalCapability extends AgentApprovalBinding {
  token: string
}

export interface BotStreamAccessChecker {
  isStreamActionableForBot(workspaceId: string, botId: string, streamId: string): Promise<boolean>
}

interface DecisionServiceDeps {
  pool: Pool
  botChannelService: BotStreamAccessChecker
}

export interface SealedBody {
  ciphertext: string
  envelope: EnclaveStreamEnvelope
}

export interface RequestDecisionParams {
  workspaceId: string
  streamId: string
  botId: string
  runtimeSessionId?: string
  invocationId?: string
  decisionId?: string
  title?: string
  bodyMarkdown?: string
  options: Array<{ id: string; label?: string; tone: DecisionOptionTone }>
  sealed?: SealedBody
  allowNote: boolean
  externalRef?: string
  expiresAt?: Date
}

export interface ResolveDecisionParams {
  workspaceId: string
  id: string
  userId: string
  optionId: string
  note?: string
  sealedNote?: SealedBody
  version: number
}

export class DecisionService {
  private readonly pool: Pool
  private readonly botChannelService: BotStreamAccessChecker

  constructor(deps: DecisionServiceDeps) {
    this.pool = deps.pool
    this.botChannelService = deps.botChannelService
  }

  async request(params: RequestDecisionParams): Promise<DecisionRequestRecord> {
    if (!(await this.botChannelService.isStreamActionableForBot(params.workspaceId, params.botId, params.streamId))) {
      throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
    }

    return withTransaction(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, params.workspaceId, params.streamId)
      if (!stream) {
        throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
      }
      const rootStreamId = stream.rootStreamId ?? stream.id

      const card = sealOrPlaintextCard(
        params,
        await E2eStreamsRepository.isE2eStream(client, params.workspaceId, rootStreamId)
      )

      const invocation = params.invocationId
        ? await BotInvocationRepository.findLiveClaimedForBot(client, {
            workspaceId: params.workspaceId,
            botId: params.botId,
            invocationId: params.invocationId,
          })
        : null
      if (params.invocationId && (!invocation || invocation.rootStreamId !== rootStreamId)) {
        throw new HttpError("The named invocation is not this bot's in-flight work on this stream", {
          status: 409,
          code: "DECISION_REQUESTER_NOT_ACTIVE",
        })
      }

      if (
        invocation?.claimedRuntimeSessionId &&
        params.runtimeSessionId &&
        invocation.claimedRuntimeSessionId !== params.runtimeSessionId
      ) {
        throw new HttpError("The named runtime session did not claim this invocation", {
          status: 409,
          code: "DECISION_REQUESTER_NOT_ACTIVE",
        })
      }

      const link = await BotRuntimeSessionLinkRepository.findActiveByStream(client, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        rootStreamId,
        activeStreamId: params.streamId,
      })
      if (link && params.runtimeSessionId && link.runtimeSessionId !== params.runtimeSessionId) {
        throw new HttpError("The named runtime session is not linked to this stream", {
          status: 409,
          code: "DECISION_REQUESTER_NOT_ACTIVE",
        })
      }
      if (!link && !invocation) {
        throw new HttpError("This bot has no running session or in-flight invocation on this stream", {
          status: 409,
          code: "DECISION_REQUESTER_NOT_ACTIVE",
        })
      }

      const runtimeSessionId =
        params.runtimeSessionId ?? link?.runtimeSessionId ?? invocation?.claimedRuntimeSessionId ?? null
      if (!runtimeSessionId) {
        throw new HttpError("This bot has no runtime session to deliver the answer to", {
          status: 409,
          code: "DECISION_REQUESTER_NOT_ACTIVE",
        })
      }

      const decision = await insertDecision(client, {
        id: card.id,
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        requesterBotId: params.botId,
        requesterRuntimeSessionId: runtimeSessionId,
        requesterInvocationId: invocation?.id ?? null,
        title: card.title,
        bodyMarkdown: card.bodyMarkdown,
        options: card.options,
        ciphertext: card.ciphertext,
        envelope: card.envelope,
        allowNote: params.allowNote,
        externalRef: params.externalRef ?? null,
        expiresAt: params.expiresAt ?? null,
      })

      await this.appendRequestedEvent(client, decision, {
        actorId: params.botId,
        actorType: AuthorTypes.BOT,
        triggerMessageId: invocation?.sourceMessageId ?? undefined,
      })
      return decision
    })
  }

  private async appendRequestedEvent(
    client: Querier,
    decision: DecisionRequestRecord,
    origin: { actorId: string; actorType: AuthorType; triggerMessageId?: string; approval?: AgentApprovalCard }
  ): Promise<void> {
    const payload: DecisionRequestedEventPayload = {
      decisionId: decision.id,
      decision: serializeDecisionRequest(decision),
      triggerMessageId: origin.triggerMessageId,
      approval: origin.approval,
    }
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: decision.workspaceId,
      streamId: decision.streamId,
      eventType: "decision:requested",
      payload,
      actorId: origin.actorId,
      actorType: origin.actorType,
    })
    await OutboxRepository.insert(client, "stream:decision_requested", {
      workspaceId: decision.workspaceId,
      streamId: decision.streamId,
      event,
    })
  }

  async getById(params: { workspaceId: string; id: string }): Promise<DecisionRequestRecord | null> {
    return DecisionRequestRepository.findById(this.pool, params.workspaceId, params.id)
  }

  async requestAgentApproval(params: RequestAgentApprovalParams): Promise<DecisionRequestRecord> {
    return withTransaction(this.pool, async (client) => {
      await AgentApprovalRepository.lockBinding(client, params)
      const openId = await AgentApprovalRepository.findOpenDecisionId(client, params)
      const open = openId ? await DecisionRequestRepository.findById(client, params.workspaceId, openId) : null
      if (open) return open

      const card = await params.buildCard()
      const stream = await StreamRepository.findByTypeAndOwner(
        client,
        params.workspaceId,
        StreamTypes.SYSTEM,
        params.userId
      )
      if (!stream) {
        throw new HttpError("The key's owner has no system stream to ask in", {
          status: 409,
          code: "APPROVAL_STREAM_MISSING",
        })
      }

      const decision = await DecisionRequestRepository.insert(client, {
        id: decisionRequestId(),
        workspaceId: params.workspaceId,
        streamId: stream.id,
        requesterBotId: null,
        requesterRuntimeSessionId: null,
        requesterInvocationId: null,
        requesterUserApiKeyId: params.apiKeyId,
        title: card.title,
        bodyMarkdown: null,
        options: [
          { id: AgentApprovalOptionIds.DENY, label: "Deny", tone: "destructive" },
          { id: AgentApprovalOptionIds.APPROVE, label: "Approve", tone: "primary" },
        ],
        ciphertext: null,
        envelope: null,
        allowNote: true,
        externalRef: null,
        expiresAt: new Date(Date.now() + AGENT_APPROVAL_REQUEST_TTL_MS),
      })
      await AgentApprovalRepository.insert(client, {
        decisionRequestId: decision.id,
        workspaceId: params.workspaceId,
        operationId: params.operationId,
        requestSha256: params.requestSha256,
      })
      await this.appendRequestedEvent(client, decision, {
        actorId: AuthorTypes.SYSTEM,
        actorType: AuthorTypes.SYSTEM,
        approval: card.approval,
      })
      return decision
    })
  }

  async getAgentApproval(params: { workspaceId: string; id: string; apiKeyId: string }): Promise<AgentApprovalView> {
    const decision = await DecisionRequestRepository.findById(this.pool, params.workspaceId, params.id)
    const approval =
      decision?.requesterUserApiKeyId === params.apiKeyId
        ? await AgentApprovalRepository.findByDecisionId(this.pool, params.workspaceId, params.id)
        : null
    if (!decision || !approval) {
      throw new HttpError("Approval not found", { status: 404, code: "NOT_FOUND" })
    }
    const view = { id: decision.id, operationId: approval.operationId, note: decision.resolution?.note ?? null }

    if (decision.status === DecisionRequestStatuses.OPEN) {
      return { ...view, status: AgentApprovalStatuses.PENDING, expiresAt: decision.expiresAt }
    }
    if (decision.status !== DecisionRequestStatuses.RESOLVED || !approval.capabilityExpiresAt) {
      const denied = decision.resolution?.optionId === AgentApprovalOptionIds.DENY
      return {
        ...view,
        status: denied ? AgentApprovalStatuses.DENIED : AgentApprovalStatuses.EXPIRED,
        expiresAt: null,
      }
    }
    if (approval.consumedAt) {
      return { ...view, status: AgentApprovalStatuses.CONSUMED, expiresAt: approval.capabilityExpiresAt }
    }
    if (approval.capabilityExpiresAt.getTime() <= Date.now()) {
      return { ...view, status: AgentApprovalStatuses.EXPIRED, expiresAt: approval.capabilityExpiresAt }
    }
    if (approval.capabilityIssued) {
      return { ...view, status: AgentApprovalStatuses.APPROVED, expiresAt: approval.capabilityExpiresAt }
    }

    const token = AGENT_APPROVAL_TOKEN_PREFIX + randomBytes(AGENT_APPROVAL_TOKEN_BYTES).toString("base64url")
    const issued = await AgentApprovalRepository.issueCapability(this.pool, {
      workspaceId: params.workspaceId,
      decisionRequestId: decision.id,
      capabilityHash: hashApiKey(token),
    })
    if (!issued) {
      return { ...view, status: AgentApprovalStatuses.EXPIRED, expiresAt: approval.capabilityExpiresAt }
    }
    return { ...view, status: AgentApprovalStatuses.APPROVED, expiresAt: issued.capabilityExpiresAt, token }
  }

  async isAgentApprovalUsable(capability: AgentApprovalCapability): Promise<boolean> {
    return AgentApprovalRepository.isCapabilityUsable(this.pool, toCapabilityLookup(capability))
  }

  async consumeAgentApproval(client: Querier, capability: AgentApprovalCapability): Promise<boolean> {
    return AgentApprovalRepository.consumeCapability(client, toCapabilityLookup(capability))
  }

  async resolve(params: ResolveDecisionParams): Promise<DecisionRequestRecord> {
    return withTransaction(this.pool, async (client) => {
      const decision = await DecisionRequestRepository.findById(client, params.workspaceId, params.id)
      if (!decision) {
        throw new HttpError("Decision not found", { status: 404, code: "DECISION_NOT_FOUND" })
      }
      const access = await checkStreamAccess(client, decision.streamId, params.workspaceId, params.userId)
      const requester = decision.requesterBotId
        ? await BotRepository.findById(client, params.workspaceId, decision.requesterBotId)
        : null
      const requesterKey = decision.requesterUserApiKeyId
        ? await UserApiKeyRepository.findById(client, params.workspaceId, decision.requesterUserApiKeyId)
        : null
      if (
        !access ||
        (requester?.type === BotTypes.PERSONAL && requester.ownerUserId !== params.userId) ||
        (decision.requesterUserApiKeyId && requesterKey?.userId !== params.userId)
      ) {
        throw new HttpError("Decision not found", { status: 404, code: "DECISION_NOT_FOUND" })
      }
      if (!decision.options.some((option) => option.id === params.optionId)) {
        throw new HttpError("Unknown option for this decision", { status: 400, code: "DECISION_OPTION_UNKNOWN" })
      }
      if ((params.note !== undefined || params.sealedNote !== undefined) && !decision.allowNote) {
        throw new HttpError("This decision does not accept a note", { status: 400, code: "DECISION_NOTE_NOT_ALLOWED" })
      }
      const sealedCard = decision.ciphertext !== null
      if (sealedCard && params.note !== undefined) {
        throw new HttpError("This decision is sealed; send a sealed note", {
          status: 400,
          code: "E2E_STREAM_REQUIRES_CIPHERTEXT",
        })
      }
      if (!sealedCard && params.sealedNote !== undefined) {
        throw new HttpError("This decision is not sealed; send a plaintext note", {
          status: 400,
          code: "E2E_PAYLOAD_REQUIRES_E2E_STREAM",
        })
      }
      if (
        params.sealedNote !== undefined &&
        params.sealedNote.envelope.aad !== decisionAad("decision-note", decision.streamId, decision.id, params.userId)
      ) {
        throw new HttpError("The sealed note is bound to a different answer", {
          status: 400,
          code: "DECISION_SEAL_AAD_MISMATCH",
        })
      }

      const resolution: DecisionResolution = {
        optionId: params.optionId,
        note: params.note,
        ...(params.sealedNote === undefined
          ? {}
          : { noteCiphertext: params.sealedNote.ciphertext, noteEnvelope: params.sealedNote.envelope }),
        decidedBy: params.userId,
        decidedAt: new Date().toISOString(),
      }
      const resolved = await DecisionRequestRepository.resolve(client, {
        workspaceId: params.workspaceId,
        id: params.id,
        expectedVersion: params.version,
        resolution,
      })
      if (!resolved) {
        const current = await DecisionRequestRepository.findById(client, params.workspaceId, params.id)
        throw new HttpError("Decision is no longer open", {
          status: 409,
          code: "DECISION_NOT_OPEN",
          details: current ? serializeDecisionRequest(current) : undefined,
        })
      }

      if (resolved.requesterUserApiKeyId && params.optionId === AgentApprovalOptionIds.APPROVE) {
        await AgentApprovalRepository.grantCapability(client, {
          workspaceId: params.workspaceId,
          decisionRequestId: resolved.id,
          ttlMs: AGENT_APPROVAL_CAPABILITY_TTL_MS,
        })
      }

      await this.appendResolvedEvent(client, resolved)
      await this.notifyRequester(client, resolved, "bot_decision:resolved")
      return resolved
    })
  }

  async cancel(params: { workspaceId: string; id: string; version?: number }): Promise<DecisionRequestRecord | null> {
    return withTransaction(this.pool, async (client) => {
      const cancelled = await DecisionRequestRepository.cancel(client, params)
      if (!cancelled) return null
      await this.appendResolvedEvent(client, cancelled)
      await this.notifyRequester(client, cancelled, "bot_decision:cancelled")
      return cancelled
    })
  }

  async expireDue(now: Date = new Date()): Promise<DecisionRequestRecord[]> {
    return withTransaction(this.pool, async (client) => {
      const expired = await DecisionRequestRepository.expireDue(client, now)
      for (const decision of expired) {
        await this.appendResolvedEvent(client, decision)
        await this.notifyRequester(client, decision, "bot_decision:cancelled")
      }
      return expired
    })
  }

  private async appendResolvedEvent(client: Querier, decision: DecisionRequestRecord): Promise<void> {
    const payload: DecisionResolvedEventPayload = {
      decisionId: decision.id,
      status: decision.status,
      resolution: decision.resolution ?? undefined,
      version: decision.version,
    }
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: decision.workspaceId,
      streamId: decision.streamId,
      eventType: "decision:resolved",
      payload,
      ...resolvedEventActor(decision),
    })
    await OutboxRepository.insert(client, "stream:decision_resolved", {
      workspaceId: decision.workspaceId,
      streamId: decision.streamId,
      event,
    })
  }

  private async notifyRequester(
    client: Querier,
    decision: DecisionRequestRecord,
    eventType: "bot_decision:resolved" | "bot_decision:cancelled"
  ): Promise<void> {
    if (!decision.requesterBotId || !decision.requesterRuntimeSessionId) return
    await OutboxRepository.insert(client, eventType, {
      workspaceId: decision.workspaceId,
      botId: decision.requesterBotId,
      streamId: decision.streamId,
      runtimeSessionId: decision.requesterRuntimeSessionId,
      decisionId: decision.id,
      status: decision.status,
      optionId: decision.resolution?.optionId ?? null,
      note: decision.resolution?.note ?? null,
      noteCiphertext: decision.resolution?.noteCiphertext ?? null,
      noteEnvelope: decision.resolution?.noteEnvelope ?? null,
      decidedBy: decision.resolution?.decidedBy ?? null,
      version: decision.version,
    })
  }
}

function resolvedEventActor(decision: DecisionRequestRecord): { actorId: string | undefined; actorType: AuthorType } {
  if (decision.status === DecisionRequestStatuses.RESOLVED) {
    return { actorId: decision.resolution?.decidedBy, actorType: AuthorTypes.USER }
  }
  if (decision.requesterBotId) return { actorId: decision.requesterBotId, actorType: AuthorTypes.BOT }
  return { actorId: AuthorTypes.SYSTEM, actorType: AuthorTypes.SYSTEM }
}

function toCapabilityLookup(capability: AgentApprovalCapability): AgentApprovalBinding & { capabilityHash: string } {
  return {
    workspaceId: capability.workspaceId,
    apiKeyId: capability.apiKeyId,
    operationId: capability.operationId,
    requestSha256: capability.requestSha256,
    capabilityHash: hashApiKey(capability.token),
  }
}

function decisionAad(
  label: "decision" | "decision-note",
  streamId: string,
  decisionId: string,
  actorId: string
): string {
  return Buffer.from(`${streamId}|${label}|${decisionId}|${actorId}`, "utf8").toString("base64")
}

function sealOrPlaintextCard(
  params: RequestDecisionParams,
  isE2eStream: boolean
): {
  id: string
  title: string
  bodyMarkdown: string | null
  options: DecisionOption[]
  ciphertext: string | null
  envelope: EnclaveStreamEnvelope | null
} {
  if (isE2eStream) {
    if (!params.sealed) {
      throw new HttpError("Stream is end-to-end encrypted; seal the decision", {
        status: 400,
        code: "E2E_STREAM_REQUIRES_CIPHERTEXT",
      })
    }
    if (!params.decisionId) {
      throw new HttpError("A sealed decision carries the id its ciphertext is bound to", {
        status: 400,
        code: "DECISION_ID_REQUIRED",
      })
    }
    if (params.title !== undefined || params.bodyMarkdown !== undefined || params.options.some((o) => o.label)) {
      throw new HttpError("Stream is end-to-end encrypted; the question travels sealed, not in title or labels", {
        status: 400,
        code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
      })
    }
    if (params.sealed.envelope.aad !== decisionAad("decision", params.streamId, params.decisionId, params.botId)) {
      throw new HttpError("The sealed decision is bound to a different card", {
        status: 400,
        code: "DECISION_SEAL_AAD_MISMATCH",
      })
    }
    return {
      id: params.decisionId,
      title: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
      bodyMarkdown: null,
      options: params.options.map((option) => ({
        id: option.id,
        label: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
        tone: option.tone,
      })),
      ciphertext: params.sealed.ciphertext,
      envelope: params.sealed.envelope,
    }
  }

  if (params.sealed) {
    throw new HttpError("Stream is not end-to-end encrypted; send the decision in plaintext", {
      status: 400,
      code: "E2E_PAYLOAD_REQUIRES_E2E_STREAM",
    })
  }
  const labelled = params.options.map((option) => ({ id: option.id, label: option.label, tone: option.tone }))
  if (params.title === undefined || labelled.some((option) => option.label === undefined)) {
    throw new HttpError("A plaintext decision needs a title and a label on every option", {
      status: 400,
      code: "DECISION_PLAINTEXT_INCOMPLETE",
    })
  }
  return {
    id: params.decisionId ?? decisionRequestId(),
    title: params.title,
    bodyMarkdown: params.bodyMarkdown ?? null,
    options: labelled as DecisionOption[],
    ciphertext: null,
    envelope: null,
  }
}

async function insertDecision(
  client: Querier,
  params: Parameters<typeof DecisionRequestRepository.insert>[1]
): Promise<DecisionRequestRecord> {
  try {
    return await DecisionRequestRepository.insert(client, params)
  } catch (error) {
    if (!isUniqueViolation(error, "decision_requests_pkey")) throw error
    throw new HttpError("A decision with this id already exists", {
      status: 409,
      code: "DECISION_ALREADY_EXISTS",
    })
  }
}
