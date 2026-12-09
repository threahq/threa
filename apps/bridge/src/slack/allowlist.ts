import { z } from "zod"
import type { SlackMessage } from "./types"

const conversationId = z.union([z.string(), z.looseObject({ id: z.string() }).transform(({ id }) => id)])

const namedConversationsSchema = z.looseObject({
  channel: conversationId.optional(),
  channel_id: z.string().optional(),
  item: z.looseObject({ channel: z.string().optional() }).optional(),
  old_channel_id: z.string().optional(),
  new_channel_id: z.string().optional(),
})

const quotedMessageSchema = z.looseObject({
  channel_id: z.string().optional(),
  is_share: z.boolean().optional(),
  is_msg_unfurl: z.boolean().optional(),
})

export class ChannelAllowlist {
  constructor(private readonly channelIds: ReadonlySet<string> | null) {}

  allows(channelId: string): boolean {
    return this.channelIds === null || this.channelIds.has(channelId)
  }

  allowsEvent(event: Record<string, unknown>): boolean {
    if (this.channelIds === null) return true
    const named = namedConversationsSchema.safeParse(event)
    if (!named.success) return false
    const { channel, channel_id, item, old_channel_id, new_channel_id } = named.data
    return [channel, channel_id, item?.channel, old_channel_id, new_channel_id].every(
      (channelId) => channelId === undefined || this.allows(channelId)
    )
  }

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
