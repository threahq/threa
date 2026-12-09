import { describe, expect, it } from "bun:test"
import { foldOutcomes } from "../../../../../scripts/monitor/probes/push"
import { PUSH_DELIVERY_STATUSES } from "./delivery-repository"

describe("monitor push outcome buckets", () => {
  it("should count every terminal delivery status in an outcome bucket when the monitor folds it", () => {
    const terminal = Object.values(PUSH_DELIVERY_STATUSES).filter((status) => status !== PUSH_DELIVERY_STATUSES.PENDING)
    const counted = Object.fromEntries(
      terminal.map((status) => {
        const { retried: _retried, ...buckets } = foldOutcomes([
          { win: "since", status, reason: null, deliveries: 1, retried: 0 },
        ]).since
        return [status, Object.values(buckets).reduce((sum, count) => sum + count, 0)]
      })
    )
    expect(counted).toEqual(Object.fromEntries(terminal.map((status) => [status, 1])))
  })
})
