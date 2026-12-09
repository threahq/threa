import { Registry, Gauge, Counter, Histogram } from "prom-client"
import type { QueueDepthMetrics, QueueMetrics } from "@threahq/backend-common"

export const registry = new Registry()

export const dynamicNamingClaimsTotal = new Counter({
  name: "dynamic_naming_claims_total",
  help: "Dynamic naming claim attempts by action",
  labelNames: ["target_kind", "action", "checkpoint"],
  registers: [registry],
})

export const dynamicNamingDecisionsTotal = new Counter({
  name: "dynamic_naming_decisions_total",
  help: "Dynamic naming decisions by action",
  labelNames: ["target_kind", "action", "checkpoint"],
  registers: [registry],
})

export const poolConnectionsTotal = new Gauge({
  name: "pool_connections_total",
  help: "Total number of connections in the pool",
  labelNames: ["pool"],
  registers: [registry],
})

export const poolConnectionsIdle = new Gauge({
  name: "pool_connections_idle",
  help: "Number of idle connections in the pool",
  labelNames: ["pool"],
  registers: [registry],
})

export const poolConnectionsWaiting = new Gauge({
  name: "pool_connections_waiting",
  help: "Number of clients waiting for a connection",
  labelNames: ["pool"],
  registers: [registry],
})

export const poolUtilizationPercent = new Gauge({
  name: "pool_utilization_percent",
  help: "Pool utilization as a percentage (0-100)",
  labelNames: ["pool"],
  registers: [registry],
})

export const queueMessagesEnqueued = new Counter({
  name: "queue_messages_enqueued_total",
  help: "Total number of messages enqueued",
  labelNames: ["queue", "workspace_id"],
  registers: [registry],
})

export const queueMessagesInFlight = new Gauge({
  name: "queue_messages_in_flight",
  help: "Number of messages currently being processed",
  labelNames: ["queue"],
  registers: [registry],
})

export const queueMessagesProcessed = new Counter({
  name: "queue_messages_processed_total",
  help: "Total number of queue messages processed",
  labelNames: ["queue", "status", "workspace_id"],
  registers: [registry],
})

export const queueMessageDuration = new Histogram({
  name: "queue_message_duration_seconds",
  help: "Duration of queue message processing in seconds",
  labelNames: ["queue", "workspace_id"],
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [registry],
})

export const queueTokensStuck = new Counter({
  name: "queue_tokens_stuck_total",
  help: "Total number of queue tokens that exceeded the stuck warning threshold",
  labelNames: ["queue", "workspace_id"],
  registers: [registry],
})

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "Total number of HTTP requests",
  labelNames: ["method", "normalized_path", "status_code", "error_type", "workspace_id"],
  registers: [registry],
})

export const publicApiVersionRequests = new Counter({
  name: "public_api_version_requests_total",
  help: "Public API requests by resolved wire version and how it was resolved",
  labelNames: ["version", "source"],
  registers: [registry],
})

export const httpRequestDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "normalized_path", "status_code", "error_type", "workspace_id"],
  buckets: [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 5, 10, 20, 50],
  registers: [registry],
})

export const httpActiveConnections = new Gauge({
  name: "http_active_connections",
  help: "Number of active HTTP connections being processed",
  registers: [registry],
})

export const wsConnectionsActive = new Gauge({
  name: "ws_connections_active",
  help: "Number of active WebSocket connections by workspace and room pattern",
  labelNames: ["workspace_id", "room_pattern"],
  registers: [registry],
})

export const wsMessagesTotal = new Counter({
  name: "ws_messages_total",
  help: "Total number of WebSocket messages",
  labelNames: ["workspace_id", "direction", "event_type", "room_pattern"],
  registers: [registry],
})

export const wsConnectionDuration = new Histogram({
  name: "ws_connection_duration_seconds",
  help: "Duration of WebSocket connections in seconds",
  labelNames: ["workspace_id"],
  buckets: [1, 5, 10, 30, 60, 300, 600, 1800, 3600],
  registers: [registry],
})

export const messagesTotal = new Counter({
  name: "messages_total",
  help: "Total number of messages created",
  labelNames: ["workspace_id", "stream_type", "author_type"],
  registers: [registry],
})

export const agentSessionsActive = new Gauge({
  name: "agent_sessions_active",
  help: "Number of agent sessions by workspace and status",
  labelNames: ["workspace_id", "status"],
  registers: [registry],
})

export const agentSessionDuration = new Histogram({
  name: "agent_session_duration_seconds",
  help: "Duration of agent sessions in seconds",
  labelNames: ["workspace_id", "status"],
  buckets: [1, 5, 10, 30, 60, 120, 300, 600],
  registers: [registry],
})

export const callCfSessionCreateTotal = new Counter({
  name: "call_cf_session_create_total",
  help: "CF Realtime SFU session-create attempts by outcome",
  labelNames: ["status"],
  registers: [registry],
})

export const callCfSessionCreateDuration = new Histogram({
  name: "call_cf_session_create_duration_seconds",
  help: "CF Realtime SFU session-create latency in seconds",
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  registers: [registry],
})

export const callCfErrorsTotal = new Counter({
  name: "call_cf_errors_total",
  help: "CF Realtime proxy call failures by operation and CF error code",
  labelNames: ["operation", "cf_code"],
  registers: [registry],
})

export const callTimeToJoinSeconds = new Histogram({
  name: "call_time_to_join_seconds",
  help: "Server-side time from endpoint admission (join) to CF session creation (connected)",
  buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
  registers: [registry],
})

export const callEndedTotal = new Counter({
  name: "call_ended_total",
  help: "Calls ended by reason",
  labelNames: ["reason"],
  registers: [registry],
})

export const callRingOutcomesTotal = new Counter({
  name: "call_ring_outcomes_total",
  help: "Call ring (invitation) attempts settled by outcome",
  labelNames: ["outcome"],
  registers: [registry],
})

export const pushSendOutcomesTotal = new Counter({
  name: "push_send_outcomes_total",
  help: "Web push sends by kind, push-service outcome and provider family",
  labelNames: ["kind", "outcome", "provider"],
  registers: [registry],
})

export const pushSuppressedTotal = new Counter({
  name: "push_suppressed_total",
  help: "Push deliveries that sent nothing, by kind and reason",
  labelNames: ["kind", "reason"],
  registers: [registry],
})

export const callSweepReapedTotal = new Counter({
  name: "call_sweep_reaped_total",
  help: "Rows reaped by the call lease sweeper by kind",
  labelNames: ["kind"],
  registers: [registry],
})

export const callTransportPolicyDecisionsTotal = new Counter({
  name: "call_transport_policy_decisions_total",
  help: "Call transport policy decisions by target and reason",
  labelNames: ["target", "reason"],
  registers: [registry],
})

export const callTransportAdmissionTotal = new Counter({
  name: "call_transport_admission_total",
  help: "Deferred call admission attempts by result and reason",
  labelNames: ["result", "reason"],
  registers: [registry],
})

export const callTransportTransfersTotal = new Counter({
  name: "call_transport_transfers_total",
  help: "Call transport transfer requests by cause and target",
  labelNames: ["cause", "target"],
  registers: [registry],
})

export const callTransportPreparationDuration = new Histogram({
  name: "call_transport_preparation_duration_seconds",
  help: "Time from transfer request to authoritative transport commit",
  buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60],
  registers: [registry],
})

export const queueMessagesPending = new Gauge({
  name: "queue_messages_pending",
  help: "Claimable queue messages waiting to be processed",
  labelNames: ["queue"],
  registers: [registry],
})

export const queueOldestPendingAgeSeconds = new Gauge({
  name: "queue_oldest_pending_age_seconds",
  help: "Age in seconds of the oldest claimable queue message",
  labelNames: ["queue"],
  registers: [registry],
})

export const queueMessagesDlq = new Gauge({
  name: "queue_messages_dlq",
  help: "Queue messages currently sitting in the dead-letter queue",
  labelNames: ["queue"],
  registers: [registry],
})

export const queueMetrics: QueueMetrics = {
  enqueued: queueMessagesEnqueued,
  inFlight: queueMessagesInFlight,
  processed: queueMessagesProcessed,
  duration: queueMessageDuration,
  tokensStuck: queueTokensStuck,
}

export const queueDepthMetrics: QueueDepthMetrics = {
  pending: queueMessagesPending,
  dlq: queueMessagesDlq,
  oldestPendingAgeSeconds: queueOldestPendingAgeSeconds,
}

export const outboxBatchSize = new Histogram({
  name: "outbox_batch_size",
  help: "Number of outbox events fetched per broadcast batch",
  buckets: [1, 5, 10, 25, 50, 100],
  registers: [registry],
})

export const outboxDispatchLagSeconds = new Histogram({
  name: "outbox_dispatch_lag_seconds",
  help: "Seconds between an outbox event's creation and its socket emit (created_at is transaction-start NOW(), so a long producer transaction inflates this)",
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
  registers: [registry],
})

export const outboxBatchProcessSeconds = new Histogram({
  name: "outbox_batch_process_seconds",
  help: "Seconds from broadcast-handler batch entry to the last emit, successful batches only",
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
  registers: [registry],
})

export const outboxEventsEmitted = new Counter({
  name: "outbox_events_emitted_total",
  help: "Total number of outbox events emitted by the broadcast handler",
  labelNames: ["event_type"],
  registers: [registry],
})

export const syncCatchupEntriesReturned = new Histogram({
  name: "sync_catchup_entries_returned",
  help: "Entries returned by a sync catch-up serve",
  labelNames: ["requires_bootstrap"],
  buckets: [0, 1, 10, 50, 100, 200, 500],
  registers: [registry],
})

export const syncCatchupPayloadBytes = new Histogram({
  name: "sync_catchup_payload_bytes",
  help: "Serialized response size of a sync catch-up serve in bytes",
  buckets: [1e3, 1e4, 5e4, 1e5, 5e5, 1e6, 5e6],
  registers: [registry],
})

export const syncCatchupDurationSeconds = new Histogram({
  name: "sync_catchup_duration_seconds",
  help: "Duration of a sync catch-up serve in seconds",
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [registry],
})

export const bootstrapServePayloadBytes = new Histogram({
  name: "bootstrap_serve_payload_bytes",
  help: "Serialized response size of a bootstrap serve in bytes",
  labelNames: ["kind"],
  buckets: [1e3, 1e4, 5e4, 1e5, 5e5, 1e6, 5e6],
  registers: [registry],
})

export const bootstrapServeDurationSeconds = new Histogram({
  name: "bootstrap_serve_duration_seconds",
  help: "Duration of a bootstrap serve in seconds",
  labelNames: ["kind"],
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [registry],
})

export const bootstrapServeEntitiesReturned = new Histogram({
  name: "bootstrap_serve_entities_returned",
  help: "Top-level entities returned by a bootstrap serve",
  labelNames: ["kind"],
  buckets: [0, 10, 50, 100, 250, 500, 1000, 5000],
  registers: [registry],
})

export function collectDefaultMetrics() {
  const promClient = require("prom-client")
  promClient.collectDefaultMetrics({ register: registry })
}
