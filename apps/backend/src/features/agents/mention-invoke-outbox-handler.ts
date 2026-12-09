import type { Pool } from "pg"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"
import { PersonaRepository } from "./persona-repository"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import { parseMessagePayload } from "@threahq/record"
import { AgentTriggers, AuthorTypes } from "@threahq/types"
import { collectMentionActorRefs } from "@threahq/prosemirror"
import { logger } from "../../lib/logger"
import { JobQueues } from "../../lib/queue"
import type { ThreaQueueManager } from "../../lib/queue"
import type { OutboxEvent } from "../../lib/outbox"
import { MESSAGE_METADATA_COMMAND_KEY } from "../messaging"

export type MentionInvokeHandlerConfig = DebouncedOutboxHandlerConfig

export class MentionInvokeHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: ThreaQueueManager

  constructor(db: Pool, jobQueue: ThreaQueueManager, config?: MentionInvokeHandlerConfig) {
    super(db, { listenerId: "mention-invoke", ...config })
    this.jobQueue = jobQueue
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType !== "message:created") {
      return
    }

    const payload = parseMessagePayload(event.payload)
    if (!payload) {
      logger.debug({ eventId: event.id.toString() }, "MentionInvokeHandler: malformed event, skipping")
      return
    }

    const { streamId, workspaceId, event: messageEvent } = payload

    if (messageEvent.payload.metadata[MESSAGE_METADATA_COMMAND_KEY]) {
      return
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, workspaceId, streamId)) {
      return
    }

    if (messageEvent.actorType !== AuthorTypes.USER) {
      return
    }

    if (!messageEvent.actorId) {
      logger.warn({ streamId }, "MentionInvokeHandler: MEMBER message has no actorId, skipping")
      return
    }

    const triggeredBy = messageEvent.actorId

    const contentJson = messageEvent.payload.contentJson
    const personaIds = contentJson
      ? collectMentionActorRefs(contentJson)
          .filter((ref) => ref.actorType === "persona")
          .map((ref) => ref.actorId)
      : []
    if (personaIds.length === 0) {
      return
    }
    if (await StreamRepository.isSharedCopy(this.db, workspaceId, streamId)) return

    const personas = await PersonaRepository.findByIds(this.db, workspaceId, personaIds)

    for (const persona of personas) {
      if (persona.status !== "active") {
        continue
      }

      if (persona.managedBy === "user" && persona.ownerUserId !== triggeredBy) {
        logger.debug(
          { streamId, personaId: persona.id, ownerUserId: persona.ownerUserId, triggeredBy },
          "MentionInvokeHandler: skipping personal persona mentioned by a non-owner"
        )
        continue
      }

      logger.info(
        {
          streamId,
          messageId: messageEvent.payload.messageId,
          personaId: persona.id,
          personaSlug: persona.slug,
        },
        "Persona agent job dispatched (mention trigger)"
      )

      await this.jobQueue.send(JobQueues.PERSONA_AGENT, {
        workspaceId,
        streamId,
        messageId: messageEvent.payload.messageId,
        personaId: persona.id,
        triggeredBy,
        trigger: AgentTriggers.MENTION,
      })
    }
  }
}
