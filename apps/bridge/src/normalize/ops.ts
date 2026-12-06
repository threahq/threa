import type { IngestOp } from "@threahq/types"

type OpOf<K extends IngestOp["op"]> = Extract<IngestOp, { op: K }>

const SLACK_TS = /^(\d+)(?:\.(\d{1,6}))?$/

/**
 * A Slack `ts` (`"1765000000.000100"`, seconds with microseconds) as integer microseconds: a message's order key and
 * version. Exact, since a µs epoch stays a safe integer until the year 2255.
 */
export function slackTsToMicros(ts: string): number {
  const match = SLACK_TS.exec(ts)
  if (!match) throw new Error(`Not a Slack timestamp: ${ts}`)
  return Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"))
}

/** Integer microseconds back to Slack's `ts` form, for the `oldest` and `latest` bounds of a history read. */
export function microsToSlackTs(micros: number): string {
  return `${Math.floor(micros / 1_000_000)}.${String(micros % 1_000_000).padStart(6, "0")}`
}

export function slackTsToIso(ts: string): string {
  return new Date(Math.floor(slackTsToMicros(ts) / 1000)).toISOString()
}

/** A snapshot's version: the bridge clock in microseconds when the Slack read behind it started. */
export function bridgeClockVersion(readAt: Date): number {
  return readAt.getTime() * 1000
}

export interface AuthorFields {
  slackUserId: string
  teamId: string
  name: string
  timezone: string | null
  locale: string | null
  guest: boolean
  external: boolean
  deleted: boolean
  updatedVersion: number
}

export function authorUpsertOp(user: AuthorFields): OpOf<"author.upsert"> {
  return {
    op: "author.upsert",
    externalId: user.slackUserId,
    externalTeamId: user.teamId,
    name: user.name,
    timezone: user.timezone,
    locale: user.locale,
    guest: user.guest,
    external: user.external,
    deactivated: user.deleted,
    version: user.updatedVersion,
  }
}

export type ContainerKind = "channel" | "dm" | "group_dm"

export interface ConversationFields {
  channelId: string
  kind: ContainerKind
  isPrivate: boolean
  isExtShared: boolean
  name: string | null
}

/** A dm or group dm is always private; a channel is private when Slack says so. */
export function conversationVisibility(conversation: ConversationFields): "public" | "private" {
  return conversation.kind !== "channel" || conversation.isPrivate ? "private" : "public"
}

/**
 * Channels shared with another organization (Slack Connect) are ingested, their other-team members arriving as
 * `external` authors (D8). A deployer who must not ingest them sets this to false.
 */
const INGEST_EXT_SHARED_CONVERSATIONS: boolean = true

/** Whether the bridge ingests a conversation at all: every event and history read in it goes through here. */
export function isIngestedConversation(conversation: ConversationFields): boolean {
  return INGEST_EXT_SHARED_CONVERSATIONS || !conversation.isExtShared
}

export function containerUpsertOp(conversation: ConversationFields, version: number): OpOf<"container.upsert"> {
  return {
    op: "container.upsert",
    externalId: conversation.channelId,
    kind: conversation.kind,
    visibility: conversationVisibility(conversation),
    name: conversation.kind === "channel" ? conversation.name : null,
    version,
  }
}

export function membersSetOp(channelId: string, memberIds: string[], version: number): OpOf<"container.members.set"> {
  return { op: "container.members.set", externalId: channelId, memberExternalIds: memberIds, version }
}

/** Memory applies a batch in this order whatever the array order, so splitting in this order keeps each batch whole. */
const PHASES: Record<IngestOp["op"], number> = {
  "author.upsert": 0,
  "container.upsert": 1,
  "container.members.set": 2,
  "message.upsert": 3,
  "message.delete": 4,
  "user.revoke_keys": 5,
  "source.revoke_keys": 5,
}

/**
 * Splits ops into batches memory accepts, each at most `maxOps` ops and about `maxBytes` of JSON, in dependency order
 * (authors, containers, members, messages, deletes, revocations), so a later batch only ever names what an earlier
 * one created. Each op keeps its index into `ops`.
 */
export function toBatches(
  ops: IngestOp[],
  limits: { maxOps: number; maxBytes: number }
): Array<Array<{ index: number; op: IngestOp }>> {
  const ordered = ops.map((op, index) => ({ index, op })).sort((a, b) => PHASES[a.op.op] - PHASES[b.op.op])
  const batches: Array<Array<{ index: number; op: IngestOp }>> = []
  let current: Array<{ index: number; op: IngestOp }> = []
  let bytes = 0
  for (const entry of ordered) {
    const size = Buffer.byteLength(JSON.stringify(entry.op))
    if (current.length > 0 && (current.length >= limits.maxOps || bytes + size > limits.maxBytes)) {
      batches.push(current)
      current = []
      bytes = 0
    }
    current.push(entry)
    bytes += size
  }
  if (current.length > 0) batches.push(current)
  return batches
}
