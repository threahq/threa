/** The bridge's queues. Job data carries the Slack tenant id as `workspaceId`, the queue's sharding key. */
export const BridgeJobQueues = {
  SLACK_EVENT: "slack.event",
  SLACK_RECONCILE: "slack.reconcile",
  SLACK_BACKFILL: "slack.backfill",
  SLACK_MEMBER_SNAPSHOTS: "slack.member-snapshots",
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

/** Fresh member snapshots of the non-public conversations a reactivated user is in. */
export interface SlackMemberSnapshotsJobData {
  workspaceId: string
  slackUserId: string
}

export interface BridgeJobDataMap {
  [BridgeJobQueues.SLACK_EVENT]: SlackEventJobData
  [BridgeJobQueues.SLACK_RECONCILE]: SlackReconcileJobData
  [BridgeJobQueues.SLACK_BACKFILL]: SlackBackfillJobData
  [BridgeJobQueues.SLACK_MEMBER_SNAPSHOTS]: SlackMemberSnapshotsJobData
}
