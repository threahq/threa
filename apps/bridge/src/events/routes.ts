import type { Request, Response } from "express"
import type { Pool } from "pg"
import { z } from "zod"
import { HttpError, logger, slackEventId, type QueueManager } from "@threahq/backend-common"
import { toIngestText } from "@threahq/types"
import { BridgeJobQueues, type BridgeJobDataMap } from "../jobs"
import type { ChannelAllowlist } from "../slack/allowlist"
import { SlackEventRepository } from "./repository"
import { checkSlackSignature } from "./signature"

/** Fields per /apis/events-api ("Callback field overview") and /apis/events-api/using-http-request-urls. */
const authorizationSchema = z.looseObject({
  enterprise_id: z.string().nullable().optional(),
  team_id: z.string().nullable().optional(),
})
const urlVerificationSchema = z.looseObject({ type: z.literal("url_verification"), challenge: z.string() })
const eventCallbackSchema = z.looseObject({
  type: z.literal("event_callback"),
  event_id: z.string().min(1),
  team_id: z.string().nullable().optional(),
  context_enterprise_id: z.string().nullable().optional(),
  authorizations: z.array(authorizationSchema).optional(),
  event: z.looseObject({ type: z.string().min(1) }),
})
type EventCallback = z.infer<typeof eventCallbackSchema>

/** The installation the event arrived through: its enterprise under Enterprise Grid, else its workspace. */
function tenantOf(envelope: EventCallback): string | null {
  const installation = envelope.authorizations?.[0]
  if (installation) return installation.enterprise_id ?? installation.team_id ?? null
  return envelope.context_enterprise_id ?? envelope.team_id ?? null
}

/** Postgres jsonb refuses NUL and lone surrogates anywhere, keys included; a Slack payload may carry either. */
function storableJson(value: unknown): unknown {
  if (typeof value === "string") return toIngestText(value)
  if (Array.isArray(value)) return value.map(storableJson)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [toIngestText(key), storableJson(inner)]))
  }
  return value
}

function parseBody(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString("utf8"))
  } catch {
    throw new HttpError("Body is not JSON", { status: 400, code: "VALIDATION_ERROR" })
  }
}

/**
 * `POST /slack/events`, mounted behind `express.raw` so the signature covers the exact bytes. Each delivery is stored
 * once per `event_id` and enqueued for the worker before the 2xx, so Slack's three-second budget only ever pays for
 * two writes; the work happens off the request.
 */
export function createSlackEventHandlers(deps: {
  pool: Pool
  queue: QueueManager<BridgeJobDataMap>
  signingSecret: string
  tenantId: string
  channelAllowlist: ChannelAllowlist
}) {
  return {
    receive: async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      const check = checkSlackSignature({
        signingSecret: deps.signingSecret,
        timestamp: req.get("x-slack-request-timestamp"),
        signature: req.get("x-slack-signature"),
        rawBody,
        nowMs: Date.now(),
      })
      if (check !== "valid") {
        logger.warn({ check, retryNum: req.get("x-slack-retry-num") }, "Refused a Slack request with a bad signature")
        throw new HttpError("Invalid Slack signature", { status: 401, code: "INVALID_SIGNATURE" })
      }

      const body = parseBody(rawBody)
      const verification = urlVerificationSchema.safeParse(body)
      if (verification.success) {
        res.json({ challenge: verification.data.challenge })
        return
      }

      const callback = eventCallbackSchema.safeParse(body)
      if (!callback.success) {
        const type = (body as { type?: unknown } | null)?.type
        logger.info({ type: typeof type === "string" ? type : null }, "Ignored a Slack envelope that is not an event")
        res.status(200).end()
        return
      }

      // `token` is Slack's deprecated verification token, a shared secret the signature check replaces.
      const { token: _verificationToken, ...envelope } = callback.data
      const tenantId = tenantOf(envelope)
      if (tenantId !== deps.tenantId) {
        logger.warn({ tenantId, eventId: envelope.event_id }, "Refused a Slack event for another tenant")
        res.set("x-slack-no-retry", "1").status(200).end()
        return
      }
      // Before the insert, so no text of a conversation off the allowlist is ever written.
      if (!deps.channelAllowlist.allowsEvent(envelope.event)) {
        logger.info(
          { eventId: envelope.event_id, eventType: envelope.event.type },
          "Dropped a Slack event for a conversation off the allowlist"
        )
        res.status(200).end()
        return
      }

      const stored = await SlackEventRepository.insertIfAbsent(deps.pool, {
        id: slackEventId(),
        tenantId,
        eventId: envelope.event_id,
        eventType: toIngestText(envelope.event.type),
        payload: storableJson(envelope) as Record<string, unknown>,
      })
      // Even on a redelivery: a crash between the insert and this send heals when Slack retries.
      await deps.queue.send(
        BridgeJobQueues.SLACK_EVENT,
        { workspaceId: tenantId, slackEventId: stored.id },
        { messageId: `queue_${stored.id}` }
      )
      if (!stored.inserted) {
        logger.info(
          { eventId: envelope.event_id, retryNum: req.get("x-slack-retry-num") },
          "Slack redelivered a stored event"
        )
      }
      res.status(200).end()
    },
  }
}
