import { z } from "zod"
import type { SlackMessage } from "./types"

const conversationId = z.union([z.string(), z.looseObject({ id: z.string() }).transform(({ id }) => id)])

/**
 * Where an Events API event names a conversation: `channel`, an id or (channel_created, channel_rename) an object
 * holding one; `channel_id`; a reaction's or pin's `item.channel`; and `channel_id_changed`'s old and new ids.
 */
const namedConversationsSchema = z.looseObject({
  channel: conversationId.optional(),
  channel_id: z.string().optional(),
  item: z.looseObject({ channel: z.string().optional() }).optional(),
  old_channel_id: z.string().optional(),
  new_channel_id: z.string().optional(),
})

/** A shared, forwarded or unfurled Slack message is an attachment that names the conversation it came from. */
const quotedMessageSchema = z.looseObject({
  channel_id: z.string().optional(),
  is_share: z.boolean().optional(),
  is_msg_unfurl: z.boolean().optional(),
})

/** The conversations the bridge may read: those on `SLACK_CHANNEL_ALLOWLIST`, or without a list every one. */
export class ChannelAllowlist {
  constructor(private readonly channelIds: ReadonlySet<string> | null) {}

  allows(channelId: string): boolean {
    return this.channelIds === null || this.channelIds.has(channelId)
  }

  /**
   * Whether every conversation an event names is allowed; true for one naming none, such as `user_change`. Under a
   * list, an event whose conversation fields do not parse is refused: it may name any conversation.
   */
  allowsEvent(event: Record<string, unknown>): boolean {
    if (this.channelIds === null) return true
    const named = namedConversationsSchema.safeParse(event)
    if (!named.success) return false
    const { channel, channel_id, item, old_channel_id, new_channel_id } = named.data
    return [channel, channel_id, item?.channel, old_channel_id, new_channel_id].every(
      (channelId) => channelId === undefined || this.allows(channelId)
    )
  }

  /**
   * The message without the attachments that quote another conversation's message, unless that conversation is
   * allowed: the attachment carries the quoted text. Under a list, a quote that names no source is dropped too.
   */
  withoutUnlistedQuotes(message: SlackMessage): SlackMessage {
    if (this.channelIds === null || !Array.isArray(message.attachments)) return message
    const attachments = message.attachments.filter((attachment) => {
      const quoted = quotedMessageSchema.safeParse(attachment)
      if (!quoted.success) return false
      const { channel_id: source, is_share: isShare, is_msg_unfurl: isUnfurl } = quoted.data
      return source === undefined ? !isShare && !isUnfurl : this.allows(source)
    })
    return { ...message, attachments }
  }
}
