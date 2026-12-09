import type { Pool } from "pg"
import { INGEST_MAX_OPS, type IngestOp, type IngestRejectionCode } from "@threahq/types"
import type { ChannelMirror } from "../mirror/channels"
import type { UserMirror } from "../mirror/users"
import { toBatches } from "../normalize/ops"
import type { IngestPlan, IngestPlanner, RejectedOp } from "../normalize/plan"
import { SlackTokenRepository, type SlackTokenSession } from "../slack/tokens"
import { IngestRefusedError, type IngestTarget } from "./target"

const MAX_BATCH_BYTES = 4_000_000

const FINAL_REJECTIONS = new Set<IngestRejectionCode>(["order_key_conflict", "placement_changed"])

export type DeliveryOutcome = { kind: "delivered" } | { kind: "off" } | { kind: "dead"; code: string; details: unknown }

export interface SentOps {
  rejected: RejectedOp[]
  applied: Array<{ op: IngestOp; recordId: string | null }>
}

const isOff = ({ code }: RejectedOp) => code === "container_off"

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

  async deliver(session: SlackTokenSession, plan: IngestPlan): Promise<DeliveryOutcome> {
    try {
      const plans = [plan]
      const { rejected } = await this.send(plan.ops)
      const off = rejected.filter(isOff)
      let curable = rejected.filter((entry) => !isOff(entry))
      if (curable.some(({ code }) => FINAL_REJECTIONS.has(code))) return dead(curable)

      if (curable.length > 0) {
        const refresh = await this.deps.planner.planRefresh(session, curable)
        const { rejected: stillRejected } = await this.send([...refresh.ops, ...curable.map(({ op }) => op)])
        off.push(...stillRejected.filter(isOff))
        curable = stillRejected.filter((entry) => !isOff(entry))
        if (curable.length > 0) return dead(curable)
        plans.push(refresh)
      }
      await this.acknowledge(plans)
      return off.length === 0 ? { kind: "delivered" } : { kind: "off" }
    } catch (error) {
      if (error instanceof IngestRefusedError) return { kind: "dead", code: error.code, details: error.details }
      throw error
    }
  }

  async send(ops: IngestOp[]): Promise<SentOps> {
    const sent: SentOps = { rejected: [], applied: [] }
    for (const batch of toBatches(ops, { maxOps: INGEST_MAX_OPS, maxBytes: MAX_BATCH_BYTES })) {
      const results = await this.deps.target.deliver(batch.map((entry) => entry.op))
      for (const result of results) {
        const op = batch[result.index]!.op
        if (result.status === "rejected") sent.rejected.push({ op, code: result.code })
        if (result.status === "applied") sent.applied.push({ op, recordId: result.recordId })
      }
    }
    return sent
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
