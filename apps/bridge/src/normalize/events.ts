import { logger, type Querier } from "@threahq/backend-common"
import type { IngestOp } from "@threahq/types"
import { z } from "zod"
import { SlackTokenRepository, type SlackTokenSession, type TokenGeneration } from "../slack/tokens"
import { slackMessageSchema, slackUserSchema } from "../slack/types"
import { isTombstone, messageDeleteOp } from "./message"
import { slackTsToMicros } from "./ops"
import type { IngestPlanner, PlanResult } from "./plan"

/** The callback fields the worker reads (/apis/events-api, "Callback field overview"). */
const envelopeSchema = z.looseObject({
  event_time: z.number().optional(),
  authorizations: z.array(z.looseObject({ user_id: z.string().nullable().optional() })).optional(),
  event: z.looseObject({ type: z.string() }),
})

/** /reference/events/message and its subtypes message_changed, message_deleted, thread_broadcast, channel_convert_to_*. */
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
/** /reference/events/member_joined_channel, member_left_channel, channel_left, group_left. */
const membershipEventSchema = z.looseObject({ channel: z.string() })
/** /reference/events/user_change. */
const userChangeSchema = z.looseObject({ user: slackUserSchema })
/** /reference/events/tokens_revoked: user ids, not tokens. */
const tokensRevokedSchema = z.looseObject({
  tokens: z.looseObject({ oauth: z.array(z.string()).optional() }),
})

const MEMBERSHIP_EVENTS = new Set(["member_joined_channel", "member_left_channel", "channel_left", "group_left"])
/** /reference/events/message/channel_convert_to_private and channel_convert_to_public. */
const CONTAINER_CHANGE_SUBTYPES = new Set(["channel_convert_to_private", "channel_convert_to_public"])

const skip = (reason: string): PlanResult => ({ kind: "skip", reason })

/** A delete Slack announced, at the version of the event that announced it. */
function deletePlan(channelId: string, messageTs: string, deletedTs: string): PlanResult {
  return {
    kind: "deliver",
    plan: {
      ops: [messageDeleteOp(channelId, messageTs, slackTsToMicros(deletedTs))],
      acked: { authors: [], channels: [], retiredTokens: [] },
    },
  }
}

/** The users the event says can see it, whose tokens are tried first for its lookups. */
export function authorizedUserIds(envelope: Record<string, unknown>): string[] {
  const parsed = envelopeSchema.safeParse(envelope)
  if (!parsed.success) return []
  return (parsed.data.authorizations ?? []).flatMap((entry) => (entry.user_id ? [entry.user_id] : []))
}

/**
 * Maps one stored Events API envelope to ingest ops, or to the reason it carries none. Skips are deliberate and
 * recorded: bot posts, system subtypes, files without text, reactions and other unsubscribed types, and
 * `channel_id_changed`, which would split a container (R7-6).
 */
export class SlackEventNormalizer {
  constructor(private readonly deps: { db: Querier; tenantId: string; planner: IngestPlanner }) {}

  async plan(session: SlackTokenSession, payload: Record<string, unknown>): Promise<PlanResult> {
    const envelope = envelopeSchema.safeParse(payload)
    if (!envelope.success) return skip("malformed_envelope")
    const { event } = envelope.data
    const occurredAt = new Date((envelope.data.event_time ?? Date.now() / 1000) * 1000).toISOString()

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
      case "tokens_revoked": {
        const parsed = tokensRevokedSchema.safeParse(event)
        if (!parsed.success) return skip("malformed:tokens_revoked")
        const userIds = [...new Set(parsed.data.tokens.oauth ?? [])]
        if (userIds.length === 0) return skip("no_user_tokens_revoked")
        const stored = await this.storedTokens()
        return {
          kind: "deliver",
          plan: {
            ops: userIds.map((externalId): IngestOp => ({ op: "user.revoke_keys", externalId, occurredAt })),
            acked: {
              authors: [],
              channels: [],
              retiredTokens: stored.filter((token) => userIds.includes(token.slackUserId)),
            },
          },
        }
      }
      case "app_uninstalled":
        return {
          kind: "deliver",
          plan: {
            ops: [{ op: "source.revoke_keys", occurredAt }],
            acked: { authors: [], channels: [], retiredTokens: await this.storedTokens() },
          },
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

  /** The tokens stored now, at their versions: a reinstall after this read keeps its new token. */
  private async storedTokens(): Promise<TokenGeneration[]> {
    const rows = await SlackTokenRepository.list(this.deps.db, this.deps.tenantId)
    return rows.map(({ slackUserId, version }) => ({ slackUserId, version }))
  }

  private async planMessageEvent(session: SlackTokenSession, event: Record<string, unknown>): Promise<PlanResult> {
    const parsed = messageEventSchema.safeParse(event)
    if (!parsed.success) return skip("malformed:message")
    const { subtype, channel } = parsed.data
    if (parsed.data.channel_type === "app_home") return skip("app_home")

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
