import type { Pool } from "pg"
import { StreamRepository } from "../streams"
import { resolveDeliveryVerdict, TrustTiers } from "@threahq/agent-runtime"
import { resolveSealingContext } from "../e2e-streams"
import { PersonaRepository } from "./persona-repository"
import { PersonaConfigDraftRepository } from "./persona-config-draft-repository"
import { AgentSessionRepository } from "./session-repository"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { AuthorTypes, CompanionModes, StreamTypes, AgentSessionStatuses } from "@threahq/types"
import { logger } from "../../lib/logger"
import { JobQueues } from "../../lib/queue"
import type { ThreaQueueManager } from "../../lib/queue"
import type { OutboxEvent } from "../../lib/outbox"
import { SubagentRunRepository } from "../subagents"
import { MESSAGE_METADATA_COMMAND_KEY } from "../messaging"

export type CompanionHandlerConfig = DebouncedOutboxHandlerConfig

export class CompanionHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: ThreaQueueManager

  constructor(db: Pool, jobQueue: ThreaQueueManager, config?: CompanionHandlerConfig) {
    super(db, { listenerId: "companion", ...config })
    this.jobQueue = jobQueue
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType !== "message:created") {
      return
    }

    const payload = parseMessagePayload(event.payload)
    if (!payload) {
      logger.debug({ eventId: event.id.toString() }, "CompanionHandler: malformed event, skipping")
      return
    }

    const { streamId, workspaceId, event: messageEvent } = payload

    if (messageEvent.payload.metadata[MESSAGE_METADATA_COMMAND_KEY]) {
      return
    }

    const sealing = await resolveSealingContext(this.db, {
      workspaceId,
      streamId,
      actor: { kind: "companion" },
    })
    const verdict = resolveDeliveryVerdict({ trust: TrustTiers.FIRST_PARTY_INPROC, sealing })
    if (verdict.delivery !== "plaintext") {
      return
    }

    if (messageEvent.actorType !== AuthorTypes.USER) {
      return
    }

    if (!messageEvent.actorId) {
      logger.warn({ streamId }, "CompanionHandler: MEMBER message has no actorId, skipping")
      return
    }

    const triggeredBy = messageEvent.actorId

    const stream = await StreamRepository.findById(this.db, workspaceId, streamId)
    if (!stream) {
      logger.warn({ streamId }, "CompanionHandler: stream not found")
      return
    }
    if (stream.originWorkspaceId) return

    const activeSubagent =
      stream.type === StreamTypes.THREAD
        ? await SubagentRunRepository.findActiveByThreadStreamId(this.db, workspaceId, streamId)
        : null

    let companionSource = stream
    let persona: Awaited<ReturnType<typeof PersonaRepository.findById>> = null

    if (activeSubagent) {
      persona = await PersonaRepository.findById(this.db, workspaceId, activeSubagent.personaId)
      if (!persona || persona.status !== "active") {
        logger.warn(
          { streamId, subagentId: activeSubagent.id, personaId: activeSubagent.personaId },
          "Active subagent run's persona is missing or inactive, skipping"
        )
        return
      }
    } else {
      const rootAgents = stream.rootStreamId
        ? await StreamRepository.findAgents(this.db, workspaceId, [stream.rootStreamId])
        : new Map()
      if (rootAgents.size > 0) return
      if (stream.companionMode !== CompanionModes.ON && stream.rootStreamId) {
        const rootStream = await StreamRepository.findById(this.db, stream.workspaceId, stream.rootStreamId)
        if (
          rootStream &&
          (rootStream.type === StreamTypes.SCRATCHPAD || rootStream.type === StreamTypes.ASIDE) &&
          rootStream.companionMode === CompanionModes.ON
        ) {
          companionSource = rootStream
        }
      }

      if (companionSource.companionMode !== CompanionModes.ON) {
        return
      }

      persona = companionSource.companionPersonaId
        ? await PersonaRepository.findById(this.db, companionSource.workspaceId, companionSource.companionPersonaId!)
        : null

      if (!persona || persona.status !== "active") {
        persona = await PersonaRepository.getSystemDefault(this.db, companionSource.workspaceId)
      }

      if (!persona) {
        logger.warn({ streamId }, "Companion mode on but no active persona available")
        return
      }
    }

    const lastSession = await AgentSessionRepository.findLatestByStream(this.db, workspaceId, streamId)

    if (lastSession) {
      const messageSequence = BigInt(messageEvent.sequence)

      if (lastSession.status === AgentSessionStatuses.PENDING || lastSession.status === AgentSessionStatuses.RUNNING) {
        logger.debug(
          {
            streamId,
            messageId: messageEvent.payload.messageId,
            sessionId: lastSession.id,
            sessionStatus: lastSession.status,
          },
          "Session already active for stream, new message will be handled in-flight"
        )
        return
      }

      if (lastSession.status === AgentSessionStatuses.COMPLETED && lastSession.lastSeenSequence) {
        if (messageSequence <= lastSession.lastSeenSequence) {
          logger.debug(
            {
              streamId,
              messageId: messageEvent.payload.messageId,
              messageSequence: messageSequence.toString(),
              lastSeenSequence: lastSession.lastSeenSequence.toString(),
            },
            "Message already seen by previous session, skipping"
          )
          return
        }
      }
    }

    const testDraft = await PersonaConfigDraftRepository.findByTestStreamId(
      this.db,
      companionSource.workspaceId,
      companionSource.id
    )

    logger.info(
      { streamId, messageId: messageEvent.payload.messageId, personaId: persona.id, personaDraftId: testDraft?.id },
      "Persona agent job dispatched (companion mode)"
    )

    await this.jobQueue.send(JobQueues.PERSONA_AGENT, {
      workspaceId: stream.workspaceId,
      streamId,
      messageId: messageEvent.payload.messageId,
      personaId: persona.id,
      triggeredBy,
      ...(testDraft ? { personaDraftId: testDraft.id } : {}),
    })
  }
}
