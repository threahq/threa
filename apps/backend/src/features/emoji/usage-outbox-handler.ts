import type { Pool } from "pg"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import type { ReactionOutboxPayload } from "../../lib/outbox"
import { EmojiUsageRepository } from "./usage-repository"
import { parseMessagePayload } from "@threahq/record"
import { AuthorTypes } from "@threahq/types"
import { logger } from "../../lib/logger"
import { emojiUsageId } from "../../lib/id"
import { isValidShortcode } from "./emoji"
import { stripColons } from "./custom-emoji"
import { CustomEmojiRepository } from "./custom-emoji-repository"
import type { OutboxEvent } from "../../lib/outbox"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"

export type EmojiUsageHandlerConfig = DebouncedOutboxHandlerConfig

function extractShortcodeCandidates(content: string): Map<string, number> {
  const counts = new Map<string, number>()
  const regex = /:([a-z0-9_+-]+):/g
  let match

  while ((match = regex.exec(content)) !== null) {
    const shortcode = match[1]
    counts.set(shortcode, (counts.get(shortcode) ?? 0) + 1)
  }

  return counts
}

async function keepKnownShortcodes(db: Pool, workspaceId: string, shortcodes: string[]): Promise<Set<string>> {
  const known = new Set(shortcodes.filter((shortcode) => isValidShortcode(shortcode)))
  const unknown = shortcodes.filter((shortcode) => !known.has(shortcode))
  const custom = await CustomEmojiRepository.findByNames(db, workspaceId, unknown)
  for (const emoji of custom) known.add(emoji.name)
  return known
}

export class EmojiUsageHandler extends DebouncedOutboxHandler<OutboxEvent> {
  constructor(db: Pool, config?: EmojiUsageHandlerConfig) {
    super(db, { listenerId: "emoji-usage", ...config })
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "message:created") {
      await this.handleMessageCreated(event)
    } else if (event.eventType === "reaction:added") {
      await this.handleReactionAdded(event)
    }
  }

  private async handleMessageCreated(outboxEvent: { id: bigint; payload: unknown }): Promise<void> {
    const payload = parseMessagePayload(outboxEvent.payload)
    if (!payload) {
      logger.debug({ eventId: outboxEvent.id.toString() }, "EmojiUsageHandler: malformed message event, skipping")
      return
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return
    }

    if (payload.event.actorType !== AuthorTypes.USER) {
      return
    }

    const userId = payload.event.actorId
    if (!userId) {
      logger.warn({ eventId: outboxEvent.id.toString() }, "EmojiUsageHandler: USER message has no actorId, skipping")
      return
    }

    const content = payload.event.payload.contentMarkdown
    const candidates = extractShortcodeCandidates(content)

    if (candidates.size === 0) {
      return
    }
    if (await StreamRepository.isSharedCopy(this.db, payload.workspaceId, payload.streamId)) return

    const known = await keepKnownShortcodes(this.db, payload.workspaceId, [...candidates.keys()])
    const emojiCounts = [...candidates.entries()].filter(([shortcode]) => known.has(shortcode))
    if (emojiCounts.length === 0) return

    const items = emojiCounts.map(([shortcode, count]) => ({
      id: emojiUsageId(),
      workspaceId: payload.workspaceId,
      userId,
      interactionType: "message" as const,
      shortcode,
      occurrenceCount: count,
      sourceId: payload.event.payload.messageId,
    }))

    await EmojiUsageRepository.insertBatch(this.db, items)

    logger.debug(
      {
        eventId: outboxEvent.id.toString(),
        messageId: payload.event.payload.messageId,
        emojiCount: emojiCounts.length,
      },
      "Emoji usage tracked for message"
    )
  }

  private async handleReactionAdded(outboxEvent: { id: bigint; payload: unknown }): Promise<void> {
    const payload = outboxEvent.payload as ReactionOutboxPayload

    if (!payload.workspaceId || !payload.userId || !payload.emoji || !payload.messageId) {
      logger.debug({ eventId: outboxEvent.id.toString() }, "EmojiUsageHandler: malformed reaction event, skipping")
      return
    }

    if (payload.actorType && payload.actorType !== AuthorTypes.USER) {
      return
    }

    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return
    }

    const shortcode = stripColons(payload.emoji)

    if (await StreamRepository.isSharedCopy(this.db, payload.workspaceId, payload.streamId)) return

    const known = await keepKnownShortcodes(this.db, payload.workspaceId, [shortcode])
    if (!known.has(shortcode)) return

    await EmojiUsageRepository.insert(this.db, {
      id: emojiUsageId(),
      workspaceId: payload.workspaceId,
      userId: payload.userId,
      interactionType: "message_reaction",
      shortcode,
      occurrenceCount: 1,
      sourceId: payload.messageId,
    })

    logger.debug(
      {
        eventId: outboxEvent.id.toString(),
        messageId: payload.messageId,
        emoji: shortcode,
      },
      "Emoji usage tracked for reaction"
    )
  }
}
