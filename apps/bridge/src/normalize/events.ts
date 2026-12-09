import { logger } from "@threahq/backend-common"
import { z } from "zod"
import type { ChannelAllowlist } from "../slack/allowlist"
import type { SlackTokenSession } from "../slack/tokens"
import { slackMessageSchema, slackUserSchema } from "../slack/types"
import { isTombstone, messageDeleteOp } from "./message"
import { slackTsToMicros } from "./ops"
import type { IngestPlanner, PlanResult } from "./plan"

const envelopeSchema = z.looseObject({
  authorizations: z.array(z.looseObject({ user_id: z.string().nullable().optional() })).optional(),
  event: z.looseObject({ type: z.string() }),
})

const messageEventSchema = z.looseObject({
  type: z.literal("message"),
  subtype: z.string().optional(),
  channel: z.string(),
  channel_type: z.string().optional(),
})
const messageChangedSchema = z.looseObject({
  channel: z.string(),
  message: slackMessageSchema,
  ts: z.string().optional(),
  event_ts: z.string().optional(),
})
const messageDeletedSchema = z.looseObject({
  channel: z.string(),
  deleted_ts: z.string(),
  ts: z.string(),
  event_ts: z.string().optional(),
})
const membershipEventSchema = z.looseObject({ channel: z.string() })
const userChangeSchema = z.looseObject({ user: slackUserSchema })

const MEMBERSHIP_EVENTS = new Set(["member_joined_channel", "member_left_channel", "channel_left", "group_left"])
const CONTAINER_CHANGE_SUBTYPES = new Set(["channel_convert_to_private", "channel_convert_to_public"])
const NOT_A_CHANNEL_TYPES = new Set(["im", "mpim", "app_home"])

const skip = (reason: string): PlanResult => ({ kind: "skip", reason })

function deletePlan(channelId: string, messageTs: string, deletedTs: string): PlanResult {
  return {
    kind: "deliver",
    plan: {
      ops: [messageDeleteOp(channelId, messageTs, slackTsToMicros(deletedTs))],
      acked: { authors: [], channels: [], retiredTokens: [] },
    },
  }
}

export function authorizedUserIds(envelope: Record<string, unknown>): string[] {
  const parsed = envelopeSchema.safeParse(envelope)
  if (!parsed.success) return []
  return (parsed.data.authorizations ?? []).flatMap((entry) => (entry.user_id ? [entry.user_id] : []))
}

export class SlackEventNormalizer {
  constructor(private readonly deps: { planner: IngestPlanner; channelAllowlist: ChannelAllowlist }) {}

  async plan(session: SlackTokenSession, payload: Record<string, unknown>): Promise<PlanResult> {
    const envelope = envelopeSchema.safeParse(payload)
    if (!envelope.success) return skip("malformed_envelope")
    const { event } = envelope.data
    if (!this.deps.channelAllowlist.allowsEvent(event)) return skip("conversation_not_allowed")

    if (event.type === "message") return this.planMessageEvent(session, event)
    if (MEMBERSHIP_EVENTS.has(event.type)) {
      const parsed = membershipEventSchema.safeParse(event)
      return parsed.success
        ? this.deps.planner.planMembers(session, parsed.data.channel)
        : skip(`malformed:${event.type}`)
    }
    switch (event.type) {
      case "user_change": {
        const parsed = userChangeSchema.safeParse(event)
        return parsed.success ? this.deps.planner.planAuthor(session, parsed.data.user) : skip("malformed:user_change")
      }
      case "channel_id_changed":
        logger.warn(
          { oldChannelId: event.old_channel_id, newChannelId: event.new_channel_id },
          "Slack changed a channel id; the bridge does not follow it (known gap R7-6)"
        )
        return skip("channel_id_changed")
      default:
        return skip(`unhandled:${event.type}`)
    }
  }

  private async planMessageEvent(session: SlackTokenSession, event: Record<string, unknown>): Promise<PlanResult> {
    const parsed = messageEventSchema.safeParse(event)
    if (!parsed.success) return skip("malformed:message")
    const { subtype, channel, channel_type: channelType } = parsed.data
    if (channelType !== undefined && NOT_A_CHANNEL_TYPES.has(channelType)) return skip("not_a_channel")

    if (subtype !== undefined && CONTAINER_CHANGE_SUBTYPES.has(subtype)) {
      return this.deps.planner.planContainer(session, channel)
    }
    if (subtype === "message_deleted") {
      const deleted = messageDeletedSchema.safeParse(event)
      if (!deleted.success) return skip("malformed:message_deleted")
      return deletePlan(channel, deleted.data.deleted_ts, deleted.data.event_ts ?? deleted.data.ts)
    }

    let message: unknown = event
    if (subtype === "message_changed") {
      const changed = messageChangedSchema.safeParse(event)
      if (!changed.success) return skip("malformed:message_changed")
      if (isTombstone(changed.data.message)) {
        const deletedTs = changed.data.event_ts ?? changed.data.ts
        if (deletedTs === undefined) return skip("malformed:message_changed")
        return deletePlan(channel, changed.data.message.ts, deletedTs)
      }
      message = changed.data.message
    }
    const slackMessage = slackMessageSchema.safeParse(message)
    if (!slackMessage.success) return skip("malformed:message")
    const { plan, skipped } = await this.deps.planner.planMessages(session, channel, [slackMessage.data])
    return plan ? { kind: "deliver", plan } : skip(skipped[0]?.reason ?? "no_message")
  }
}
