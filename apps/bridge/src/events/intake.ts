import type { Pool } from "pg"
import { z } from "zod"
import { logger, slackEventId, type QueueManager } from "@threahq/backend-common"
import { toIngestText } from "@threahq/types"
import { BridgeJobQueues, type BridgeJobDataMap } from "../jobs"
import type { ChannelAllowlist } from "../slack/allowlist"
import { SlackEventRepository } from "./repository"

const authorizationSchema = z.looseObject({
  enterprise_id: z.string().nullable().optional(),
  team_id: z.string().nullable().optional(),
})
const eventCallbackSchema = z.looseObject({
  type: z.literal("event_callback"),
  event_id: z.string().min(1),
  team_id: z.string().nullable().optional(),
  context_enterprise_id: z.string().nullable().optional(),
  authorizations: z.array(authorizationSchema).optional(),
  event: z.looseObject({ type: z.string().min(1) }),
})
type EventCallback = z.infer<typeof eventCallbackSchema>

function tenantOf(envelope: EventCallback): string | null {
  const installation = envelope.authorizations?.[0]
  if (installation) return installation.enterprise_id ?? installation.team_id ?? null
  return envelope.context_enterprise_id ?? envelope.team_id ?? null
}

function storableJson(value: unknown): unknown {
  if (typeof value === "string") return toIngestText(value)
  if (Array.isArray(value)) return value.map(storableJson)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [toIngestText(key), storableJson(inner)]))
  }
  return value
}

export type IntakeOutcome = "stored" | "redelivered" | "other_tenant" | "not_allowed" | "not_an_event"

export class SlackEventIntake {
  constructor(
    private readonly deps: {
      pool: Pool
      queue: QueueManager<BridgeJobDataMap>
      tenantId: string
      channelAllowlist: ChannelAllowlist
    }
  ) {}

  async receive(body: unknown, context: { retryNum: string | number | null }): Promise<IntakeOutcome> {
    const callback = eventCallbackSchema.safeParse(body)
    if (!callback.success) {
      const type = (body as { type?: unknown } | null)?.type
      logger.info({ type: typeof type === "string" ? type : null }, "Ignored a Slack envelope that is not an event")
      return "not_an_event"
    }

    const { token: _verificationToken, ...envelope } = callback.data
    const tenantId = tenantOf(envelope)
    if (tenantId !== this.deps.tenantId) {
      logger.warn({ tenantId, eventId: envelope.event_id }, "Refused a Slack event for another tenant")
      return "other_tenant"
    }
    if (!this.deps.channelAllowlist.allowsEvent(envelope.event)) {
      logger.info(
        { eventId: envelope.event_id, eventType: envelope.event.type },
        "Dropped a Slack event for a conversation off the allowlist"
      )
      return "not_allowed"
    }

    const stored = await SlackEventRepository.insertIfAbsent(this.deps.pool, {
      id: slackEventId(),
      tenantId,
      eventId: envelope.event_id,
      eventType: toIngestText(envelope.event.type),
      payload: storableJson(envelope) as Record<string, unknown>,
    })
    await this.deps.queue.send(
      BridgeJobQueues.SLACK_EVENT,
      { workspaceId: tenantId, slackEventId: stored.id },
      { messageId: `queue_${stored.id}` }
    )
    if (stored.inserted) return "stored"
    logger.info({ eventId: envelope.event_id, retryNum: context.retryNum }, "Slack redelivered a stored event")
    return "redelivered"
  }
}
