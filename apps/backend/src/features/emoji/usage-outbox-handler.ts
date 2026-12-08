import type { Pool } from "pg"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import type { ReactionOutboxPayload } from "../../lib/outbox"
import { EmojiUsageRepository } from "./usage-repository"
import { parseMessagePayload } from "../../lib/outbox"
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

/**
 * Count shortcodes in already-normalized content (raw emoji already converted
 * to :shortcode:), keyed by shortcode without colons.
 */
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

/** Keeps built-in shortcodes and the ones naming this workspace's custom emoji, in one lookup. */
async function keepKnownShortcodes(db: Pool, workspaceId: string, shortcodes: string[]): Promise<Set<string>> {
  const known = new Set(shortcodes.filter((shortcode) => isValidShortcode(shortcode)))
  const unknown = shortcodes.filter((shortcode) => !known.has(shortcode))
  const custom = await CustomEmojiRepository.findByNames(db, workspaceId, unknown)
  for (const emoji of custom) known.add(emoji.name)
  return known
}

/** Tracks emoji usage from message/reaction outbox events for personalized ordering. */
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

    // E2E streams: contentMarkdown is ciphertext, so emoji extraction would
    // produce garbage. Skip without inspecting the message.
    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return
    }

    // Only track user messages (not persona/system messages)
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
    // A shared copy mirrors another workspace's channel; its automation runs there.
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

    // Single batch insert query, INV-30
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

    // Only track reactions from workspace users. Persona/bot reactions (the
    // agent's react_to_message tool) must not feed a human's emoji
    // personalization. A missing actorType means a legacy/user reaction.
    if (payload.actorType && payload.actorType !== AuthorTypes.USER) {
      return
    }

    // E2E streams: don't record reaction usage. A reaction on a private
    // message is itself sensitive metadata, and Phase 1 keeps these streams
    // opaque to backend personalization.
    if (await E2eStreamsRepository.isE2eStream(this.db, payload.workspaceId, payload.streamId)) {
      return
    }

    const shortcode = stripColons(payload.emoji)

    if (await StreamRepository.isSharedCopy(this.db, payload.workspaceId, payload.streamId)) return

    const known = await keepKnownShortcodes(this.db, payload.workspaceId, [shortcode])
    if (!known.has(shortcode)) return

    // Single insert query, INV-30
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
