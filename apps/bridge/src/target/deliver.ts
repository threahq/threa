import type { Pool } from "pg"
import { INGEST_MAX_OPS, type IngestOp, type IngestRejectionCode } from "@threahq/types"
import type { ChannelMirror } from "../mirror/channels"
import type { UserMirror } from "../mirror/users"
import { toBatches } from "../normalize/ops"
import type { IngestPlan, IngestPlanner, RejectedOp } from "../normalize/plan"
import { SlackTokenRepository, type SlackTokenSession } from "../slack/tokens"
import { IngestRefusedError, type IngestTarget } from "./target"

/** Below the memory service's 5 MB ingest body limit, with room for the envelope. */
const MAX_BATCH_BYTES = 4_000_000

/** Rejections the mirror cannot cure: the same op is refused however often it is sent. */
const FINAL_REJECTIONS = new Set<IngestRejectionCode>(["order_key_conflict", "placement_changed"])

export type DeliveryOutcome = { kind: "delivered" } | { kind: "dead"; code: string; details: unknown }

function dead(rejected: RejectedOp[]): DeliveryOutcome {
  return {
    kind: "dead",
    code: (rejected.find(({ code }) => FINAL_REJECTIONS.has(code)) ?? rejected[0]!).code,
    details: rejected.map(({ op, code }) => ({
      code,
      op: op.op,
      externalId: "externalId" in op ? op.externalId : null,
    })),
  }
}

/**
 * Delivers plans to the target and, once memory has acknowledged a plan, makes the mirror say so: the snapshots'
 * conversations are recorded, the authors marked delivered, dead tokens deleted.
 */
export class PlanDelivery {
  constructor(
    private readonly deps: {
      pool: Pool
      tenantId: string
      target: IngestTarget
      planner: IngestPlanner
      users: UserMirror
      channels: ChannelMirror
    }
  ) {}

  /**
   * Sends the plan's ops in dependency-ordered batches. `applied` and `stale` both acknowledge an op. A rejection for a
   * container, author or member memory lacks means the mirror is behind: those are read from Slack again and the
   * rejected ops retried once behind them. A rejection after that, a final rejection, or a refused batch is `dead`, so
   * nothing is ever `delivered` with a rejected op. Errors that can heal (memory down or unreachable) are thrown for
   * the queue to retry.
   */
  async deliver(session: SlackTokenSession, plan: IngestPlan): Promise<DeliveryOutcome> {
    try {
      const rejected = await this.send(plan.ops)
      if (rejected.length === 0) {
        await this.acknowledge([plan])
        return { kind: "delivered" }
      }
      if (rejected.some(({ code }) => FINAL_REJECTIONS.has(code))) return dead(rejected)

      const refresh = await this.deps.planner.planRefresh(session, rejected)
      const stillRejected = await this.send([...refresh.ops, ...rejected.map(({ op }) => op)])
      if (stillRejected.length > 0) return dead(stillRejected)
      await this.acknowledge([plan, refresh])
      return { kind: "delivered" }
    } catch (error) {
      if (error instanceof IngestRefusedError) return { kind: "dead", code: error.code, details: error.details }
      throw error
    }
  }

  private async send(ops: IngestOp[]): Promise<RejectedOp[]> {
    const rejected: RejectedOp[] = []
    for (const batch of toBatches(ops, { maxOps: INGEST_MAX_OPS, maxBytes: MAX_BATCH_BYTES })) {
      const results = await this.deps.target.deliver(batch.map((entry) => entry.op))
      for (const result of results) {
        if (result.status === "rejected") rejected.push({ op: batch[result.index]!.op, code: result.code })
      }
    }
    return rejected
  }

  private async acknowledge(plans: IngestPlan[]): Promise<void> {
    await this.deps.channels.record(plans.flatMap((plan) => plan.acked.channels))
    await this.deps.users.markDelivered(plans.flatMap((plan) => plan.acked.authors))
    await SlackTokenRepository.deleteMany(
      this.deps.pool,
      this.deps.tenantId,
      plans.flatMap((plan) => plan.acked.retiredTokens)
    )
  }
}
