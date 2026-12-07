import { z } from "zod"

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
}
