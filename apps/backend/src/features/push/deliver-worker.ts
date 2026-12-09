import type { JobHandler, OnDLQHook } from "@threahq/backend-common"
import type { PushDeliverJobData, PushSessionExpiredJobData } from "../../lib/queue"
import type { PushService } from "./service"

export function createPushDeliverWorker(deps: { pushService: PushService }): JobHandler<PushDeliverJobData> {
  return ({ id, data, claim }) => {
    if (!claim) throw new Error("push.deliver runs only under a queue claim")
    return deps.pushService.attemptDelivery({ id, data, claim })
  }
}

export function createPushDeliverOnDLQ(deps: { pushService: PushService }): OnDLQHook<PushDeliverJobData> {
  return (querier, job) => deps.pushService.recoverDeadLetteredAttempt(querier, job)
}

export function createPushSessionExpiredWorker(deps: {
  pushService: PushService
}): JobHandler<PushSessionExpiredJobData> {
  return (job) => deps.pushService.deliverSessionExpired(job.data)
}
