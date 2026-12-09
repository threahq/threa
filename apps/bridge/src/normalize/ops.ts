import type { IngestOp } from "@threahq/types"

type OpOf<K extends IngestOp["op"]> = Extract<IngestOp, { op: K }>

const SLACK_TS = /^(\d+)(?:\.(\d{1,6}))?$/

export function slackTsToMicros(ts: string): number {
  const match = SLACK_TS.exec(ts)
  if (!match) throw new Error(`Not a Slack timestamp: ${ts}`)
  return Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"))
}

export function microsToSlackTs(micros: number): string {
  return `${Math.floor(micros / 1_000_000)}.${String(micros % 1_000_000).padStart(6, "0")}`
}

export function slackTsToIso(ts: string): string {
  return new Date(Math.floor(slackTsToMicros(ts) / 1000)).toISOString()
}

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

export interface ConversationFields {
  channelId: string
  isPrivate: boolean
  isExtShared: boolean
  name: string | null
}

export function conversationVisibility(conversation: ConversationFields): "public" | "private" {
  return conversation.isPrivate ? "private" : "public"
}

export function containerUpsertOp(conversation: ConversationFields, version: number): OpOf<"container.upsert"> {
  return {
    op: "container.upsert",
    externalId: conversation.channelId,
    kind: "channel",
    visibility: conversationVisibility(conversation),
    name: conversation.name,
    external: conversation.isExtShared,
    version,
  }
}

export function membersSetOp(channelId: string, memberIds: string[], version: number): OpOf<"container.members.set"> {
  return { op: "container.members.set", externalId: channelId, memberExternalIds: memberIds, version }
}

const PHASES: Record<IngestOp["op"], number> = {
  "author.upsert": 0,
  "container.upsert": 1,
  "container.hidden.set": 2,
  "container.members.set": 3,
  "message.upsert": 4,
  "message.delete": 5,
  "container.purge": 6,
  "user.revoke_keys": 7,
  "source.revoke_keys": 7,
}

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
