import type { Pool } from "pg"
import { logger, type JobHandler, type OnDLQHook } from "@threahq/backend-common"
import type { SlackEventJobData, SlackMemberSnapshotsJobData } from "../jobs"
import { authorizedUserIds, type SlackEventNormalizer } from "../normalize/events"
import type { IngestPlanner } from "../normalize/plan"
import { SlackTokenSession } from "../slack/tokens"
import type { PlanDelivery } from "../target/deliver"
import { SlackEventRepository } from "./repository"

interface WorkerDeps {
  pool: Pool
  tenantId: string
  tokenSecret: string
  normalizer: SlackEventNormalizer
  planner: IngestPlanner
  delivery: PlanDelivery
}

/**
 * `slack.event`: normalizes one stored event and delivers its ops. The row ends `delivered`, `skipped` with the reason,
 * or `dead` with the refusal; a failure that can heal is thrown so the queue retries it, and `onDLQ` marks the row
 * `dead` once the retries are spent.
 */
export function createSlackEventWorker(deps: WorkerDeps): {
  handle: JobHandler<SlackEventJobData>
  onDLQ: OnDLQHook<SlackEventJobData>
} {
  const { pool, tenantId } = deps

  const handle: JobHandler<SlackEventJobData> = async (job) => {
    const { slackEventId } = job.data
    const row = await SlackEventRepository.findById(pool, tenantId, slackEventId)
    if (!row || row.status !== "received") return

    const session = new SlackTokenSession(
      { pool, tenantId, tokenSecret: deps.tokenSecret },
      authorizedUserIds(row.payload)
    )
    const result = await deps.normalizer.plan(session, row.payload)
    if (result.kind === "skip") {
      logger.info({ slackEventId, eventType: row.eventType, reason: result.reason }, "Skipped a Slack event")
      await SlackEventRepository.settle(pool, { tenantId, id: slackEventId, status: "skipped", detail: result.reason })
      return
    }

    const outcome = await deps.delivery.deliver(session, result.plan)
    if (outcome.kind === "off") {
      logger.info({ slackEventId, eventType: row.eventType }, "Memory has switched this conversation off")
      await SlackEventRepository.settle(pool, {
        tenantId,
        id: slackEventId,
        status: "skipped",
        detail: "conversation_off",
      })
      return
    }
    if (outcome.kind === "dead") {
      logger.error(
        { slackEventId, eventType: row.eventType, code: outcome.code },
        "Memory refused a Slack event for good"
      )
      await SlackEventRepository.settle(pool, {
        tenantId,
        id: slackEventId,
        status: "dead",
        detail: `${outcome.code}: ${JSON.stringify(outcome.details)}`,
      })
      return
    }
    await SlackEventRepository.settle(pool, { tenantId, id: slackEventId, status: "delivered", detail: null })
  }

  const onDLQ: OnDLQHook<SlackEventJobData> = async (querier, job, error) => {
    await SlackEventRepository.settle(querier, {
      tenantId,
      id: job.data.slackEventId,
      status: "dead",
      detail: `retries_exhausted: ${error.message}`,
    })
  }

  return { handle, onDLQ }
}

/**
 * `slack.member-snapshots`: a reactivated user's memberships, which memory dropped on deactivation, come back through
 * fresh snapshots of the non-public conversations they are in. A refusal is thrown, so it ends in the queue's DLQ.
 */
export function createMemberSnapshotsWorker(
  deps: Omit<WorkerDeps, "normalizer">
): JobHandler<SlackMemberSnapshotsJobData> {
  return async (job) => {
    const { slackUserId } = job.data
    const session = new SlackTokenSession({ pool: deps.pool, tenantId: deps.tenantId, tokenSecret: deps.tokenSecret }, [
      slackUserId,
    ])
    const plan = await deps.planner.planMemberSnapshots(session, slackUserId)
    if (!plan) {
      logger.info({ slackUserId }, "A reactivated user is in no visible non-public conversation")
      return
    }
    const outcome = await deps.delivery.deliver(session, plan)
    if (outcome.kind === "dead") {
      throw new Error(
        `Memory refused member snapshots for ${slackUserId}: ${outcome.code} ${JSON.stringify(outcome.details)}`
      )
    }
  }
}
