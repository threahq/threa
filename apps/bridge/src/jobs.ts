export const BridgeJobQueues = {
  SLACK_EVENT: "slack.event",
  SLACK_RECONCILE: "slack.reconcile",
  SLACK_BACKFILL: "slack.backfill",
} as const

export interface SlackEventJobData {
  workspaceId: string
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
