import { describe, expect, test } from "bun:test"
import { queueDepthMetrics, queueMetrics, registry } from "./metrics"

function registeredNames(bundle: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(bundle).map(([slot, metric]) => {
      const name = (metric as { name: string }).name
      return [slot, registry.getSingleMetric(name) === metric ? name : `unregistered:${name}`]
    })
  )
}

describe("queue metrics handed to the backend-common queue", () => {
  test("each slot carries the registered metric dashboards query by name", () => {
    expect({ manager: registeredNames(queueMetrics), depth: registeredNames(queueDepthMetrics) }).toEqual({
      manager: {
        enqueued: "queue_messages_enqueued_total",
        inFlight: "queue_messages_in_flight",
        processed: "queue_messages_processed_total",
        duration: "queue_message_duration_seconds",
        tokensStuck: "queue_tokens_stuck_total",
      },
      depth: {
        pending: "queue_messages_pending",
        dlq: "queue_messages_dlq",
        oldestPendingAgeSeconds: "queue_oldest_pending_age_seconds",
      },
    })
  })
})
