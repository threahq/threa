/** The bridge's queues. Job data carries the Slack tenant id as `workspaceId`, the queue's sharding key. */
export const BridgeJobQueues = {
  SLACK_EVENT: "slack.event",
  SLACK_RECONCILE: "slack.reconcile",
  SLACK_BACKFILL: "slack.backfill",
} as const

export interface SlackEventJobData {
  workspaceId: string
  /** The `slack_events` row id (`sev_…`). */
  slackEventId: string
}

export interface SlackReconcileJobData {
  workspaceId: string
}

export interface SlackBackfillJobData {
  workspaceId: string
  slackUserId: string
}

export interface BridgeJobDataMap {
  [BridgeJobQueues.SLACK_EVENT]: SlackEventJobData
  [BridgeJobQueues.SLACK_RECONCILE]: SlackReconcileJobData
  [BridgeJobQueues.SLACK_BACKFILL]: SlackBackfillJobData
}
