type Labels<K extends string> = Record<K, string>

/** Structurally satisfied by Prometheus client metrics with the same label names. */
export interface QueueMetrics {
  enqueued: { inc(labels: Labels<"queue" | "workspace_id">): void }
  inFlight: { inc(labels: Labels<"queue">): void; dec(labels: Labels<"queue">): void }
  processed: { inc(labels: Labels<"queue" | "status" | "workspace_id">): void }
  duration: { observe(labels: Labels<"queue" | "workspace_id">, seconds: number): void }
  tokensStuck: { inc(labels: Labels<"queue" | "workspace_id">): void }
}

interface QueueDepthGauge {
  set(labels: Labels<"queue">, value: number): void
  reset(): void
}

export interface QueueDepthMetrics {
  pending: QueueDepthGauge
  dlq: QueueDepthGauge
  oldestPendingAgeSeconds: QueueDepthGauge
}
