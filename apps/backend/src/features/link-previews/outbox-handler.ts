import type { Pool } from "pg"
import { parseMessagePayload } from "@threahq/record"
import { isOutboxEventType } from "../../lib/outbox"
import { JobQueues } from "../../lib/queue"
import type { ThreaQueueManager } from "../../lib/queue"
import { logger, DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import type { OutboxEvent } from "../../lib/outbox"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"
import { enqueueDocLinkFaviconEnsures } from "./favicon-ensure"

const LINK_PREVIEW_EVENT_TYPES = new Set(["message:created", "message:edited"])

export type LinkPreviewHandlerConfig = DebouncedOutboxHandlerConfig

export class LinkPreviewOutboxHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly jobQueue: ThreaQueueManager

  constructor(db: Pool, jobQueue: ThreaQueueManager, config?: LinkPreviewHandlerConfig) {
    super(db, { listenerId: "link_preview", ...config })
    this.jobQueue = jobQueue
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (isOutboxEventType(event, "doc:updated")) {
      const { workspaceId, streamId, touchedBlockIds } = event.payload
      await enqueueDocLinkFaviconEnsures(this.db, { workspaceId, docId: streamId, blockIds: touchedBlockIds })
      return
    }
    if (!LINK_PREVIEW_EVENT_TYPES.has(event.eventType)) {
      return
    }

    const payload = parseMessagePayload(event.payload)
    if (!payload) {
      return
    }

    const isEdit = event.eventType === "message:edited"
    const { workspaceId, streamId, event: messageEvent } = payload
    const { messageId, contentJson, contentMarkdown } = messageEvent.payload

    // E2E streams: contentMarkdown is ciphertext, so the URL scanner
    // would find nothing useful. Skip without inspecting the message.
    if (await E2eStreamsRepository.isE2eStream(this.db, workspaceId, streamId)) {
      return
    }

    // For creates, skip if no content. For edits, always enqueue
    // so stale previews are cleared even when all URLs are removed.
    if (!isEdit && !contentMarkdown) {
      return
    }
    if (!contentJson) {
      logger.warn(
        { messageId, eventType: event.eventType },
        "Message event carries no contentJson, link previews skipped"
      )
      return
    }
    // A shared copy mirrors another workspace's channel; its automation runs there.
    if (await StreamRepository.isSharedCopy(this.db, workspaceId, streamId)) return

    await this.jobQueue.send(JobQueues.LINK_PREVIEW_EXTRACT, {
      workspaceId,
      streamId,
      messageId,
      contentJson,
      isEdit,
    })

    logger.debug({ messageId, isEdit }, "Link preview extraction job dispatched")
  }
}
