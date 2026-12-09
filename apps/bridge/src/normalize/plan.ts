import type { IngestOp, IngestRejectionCode } from "@threahq/types"
import type { ChannelMirror, ChannelSnapshot, MirroredChannel } from "../mirror/channels"
import type { InstallationMirror } from "../mirror/installation"
import type { MirroredUser, UserMirror } from "../mirror/users"
import type { ChannelAllowlist } from "../slack/allowlist"
import type { SlackTokenSession, TokenGeneration } from "../slack/tokens"
import type { SlackMessage, SlackUser } from "../slack/types"
import { classifyMessage, isTombstone, messageDeleteOp, messageReferences, messageUpsertOp } from "./message"
import {
  authorUpsertOp,
  bridgeClockVersion,
  containerUpsertOp,
  conversationVisibility,
  membersSetOp,
  type ConversationFields,
} from "./ops"

export interface AckEffects {
  authors: Array<{ slackUserId: string; version: number }>
  channels: ChannelSnapshot[]
  retiredTokens: TokenGeneration[]
}

export interface IngestPlan {
  ops: IngestOp[]
  acked: AckEffects
}

export type PlanResult = { kind: "deliver"; plan: IngestPlan } | { kind: "skip"; reason: string }

export interface SkippedMessage {
  ts: string
  reason: string
}

export interface RejectedOp {
  op: IngestOp
  code: IngestRejectionCode
}

type ContainerState = { conversation: ConversationFields; snapshot: ChannelSnapshot | null } | { skip: string }

export class IngestPlanner {
  constructor(
    private readonly deps: {
      users: UserMirror
      channels: ChannelMirror
      installation: InstallationMirror
      channelAllowlist: ChannelAllowlist
    }
  ) {}

  async planMessages(
    session: SlackTokenSession,
    channelId: string,
    messages: SlackMessage[],
    options: { snapshotMembers?: boolean } = {}
  ): Promise<{ plan: IngestPlan | null; skipped: SkippedMessage[] }> {
    const skipped: SkippedMessage[] = []
    const kept: Array<{ message: SlackMessage; authorId: string }> = []
    const tombstones: SlackMessage[] = []
    for (const message of messages) {
      const verdict = classifyMessage(message)
      if (isTombstone(message)) tombstones.push(message)
      else if (verdict.ingest) {
        kept.push({ message: this.deps.channelAllowlist.withoutUnlistedQuotes(message), authorId: verdict.authorId })
      } else skipped.push({ ts: message.ts, reason: verdict.reason })
    }
    const skipAll = (reason: string) => ({
      plan: null,
      skipped: [
        ...skipped,
        ...[...kept.map(({ message }) => message), ...tombstones].map(({ ts }) => ({ ts, reason })),
      ],
    })
    if (kept.length === 0 && tombstones.length === 0) return { plan: null, skipped }
    const deletedMicros = bridgeClockVersion(new Date())
    const deleteOps = tombstones.map((tombstone) => messageDeleteOp(channelId, tombstone.ts, deletedMicros))

    const mirrored = await this.deps.channels.find(channelId)
    const container = await this.container(session, channelId, mirrored, options.snapshotMembers === true)
    if ("skip" in container) return skipAll(container.skip)
    const teamUrl = await this.deps.installation.teamUrl(session)
    if (teamUrl === null) return skipAll("no_team_url")

    const references = kept.map(({ message }) => messageReferences(message))
    const mentionedUserIds = references.flatMap((reference) => reference.userIds)
    const memberIds = container.snapshot?.memberIds ?? []
    const users = await this.deps.users.resolve(session, [
      ...kept.map(({ authorId }) => authorId),
      ...mentionedUserIds,
      ...memberIds,
    ])
    const channels = await this.deps.channels.findMany(references.flatMap((reference) => reference.channelIds))
    const publicName = (id: string) => {
      const mentioned = channels.get(id)
      return mentioned && conversationVisibility(mentioned) === "public" ? mentioned.name : null
    }
    const names = {
      user: (id: string) => users.get(id)?.name ?? null,
      channel: (id: string, label: string | null) => {
        if (!this.deps.channelAllowlist.allows(id)) return null
        return label ?? (id === channelId ? container.conversation.name : publicName(id))
      },
    }

    const messageOps: IngestOp[] = []
    const authorIds: string[] = []
    for (const { message, authorId } of kept) {
      const author = users.get(authorId)
      if (!author) {
        skipped.push({ ts: message.ts, reason: "author_unavailable" })
        continue
      }
      if (author.isBot) {
        skipped.push({ ts: message.ts, reason: "bot_message" })
        continue
      }
      const op = messageUpsertOp({ channelId, message, authorId, teamUrl, names })
      if (!op) {
        skipped.push({ ts: message.ts, reason: "no_text" })
        continue
      }
      messageOps.push(op)
      authorIds.push(authorId)
    }
    if (messageOps.length === 0 && deleteOps.length === 0) return { plan: null, skipped }

    const plan = this.compose(session, {
      users,
      authorIds: [...authorIds, ...mentionedUserIds, ...memberIds],
      forced: new Set(),
      snapshots: container.snapshot ? [container.snapshot] : [],
      ops: [...messageOps, ...deleteOps],
    })
    return { plan, skipped }
  }

  planMembers(session: SlackTokenSession, channelId: string): Promise<PlanResult> {
    return this.planSnapshot(session, channelId, { publicSkips: true })
  }

  planContainer(session: SlackTokenSession, channelId: string): Promise<PlanResult> {
    return this.planSnapshot(session, channelId, { publicSkips: false })
  }

  private async planSnapshot(
    session: SlackTokenSession,
    channelId: string,
    options: { publicSkips: boolean }
  ): Promise<PlanResult> {
    const snapshot = await this.deps.channels.snapshot(session, channelId)
    if (!snapshot) {
      const mirrored = await this.deps.channels.find(channelId)
      if (!mirrored || conversationVisibility(mirrored) === "public") {
        return { kind: "skip", reason: "conversation_not_visible" }
      }
      await this.deps.channels.markStale(channelId)
      return {
        kind: "deliver",
        plan: this.compose(session, {
          users: new Map(),
          authorIds: [],
          forced: new Set(),
          snapshots: [],
          ops: [membersSetOp(channelId, [], bridgeClockVersion(new Date()))],
        }),
      }
    }
    if (options.publicSkips && snapshot.memberIds === null) return { kind: "skip", reason: "public_conversation" }
    const memberIds = snapshot.memberIds ?? []
    const users = await this.deps.users.resolve(session, memberIds)
    return {
      kind: "deliver",
      plan: this.compose(session, { users, authorIds: memberIds, forced: new Set(), snapshots: [snapshot], ops: [] }),
    }
  }

  async planAuthor(session: SlackTokenSession, user: SlackUser): Promise<PlanResult> {
    if (user.is_bot) return { kind: "skip", reason: "bot_user" }
    await this.deps.users.record([user])
    const users = await this.deps.users.find([user.id])
    return {
      kind: "deliver",
      plan: this.compose(session, { users, authorIds: [user.id], forced: new Set([user.id]), snapshots: [], ops: [] }),
    }
  }

  async planChangedAuthors(session: SlackTokenSession): Promise<IngestPlan | null> {
    const users = await this.deps.users.listChangedSinceDelivery()
    if (users.size === 0) return null
    return this.compose(session, { users, authorIds: [...users.keys()], forced: new Set(), snapshots: [], ops: [] })
  }

  planRevocations(session: SlackTokenSession): IngestPlan | null {
    const plan = this.compose(session, { users: new Map(), authorIds: [], forced: new Set(), snapshots: [], ops: [] })
    return plan.ops.length === 0 ? null : plan
  }

  async planRefresh(session: SlackTokenSession, rejected: RejectedOp[]): Promise<IngestPlan> {
    const containerIds = new Set<string>()
    const userIds = new Set<string>()
    for (const { op, code } of rejected) {
      if (code === "unknown_container") {
        if (op.op === "message.upsert") containerIds.add(op.containerExternalId)
        if (op.op === "container.members.set") containerIds.add(op.externalId)
      } else if (code === "unknown_author") {
        if (op.op === "message.upsert") userIds.add(op.authorExternalId)
        if (op.op === "user.revoke_keys") userIds.add(op.externalId)
      } else if (code === "unknown_member" && op.op === "container.members.set") {
        for (const memberId of op.memberExternalIds) userIds.add(memberId)
      }
    }
    const snapshots: ChannelSnapshot[] = []
    for (const channelId of containerIds) {
      const snapshot = await this.deps.channels.snapshot(session, channelId)
      if (snapshot) snapshots.push(snapshot)
    }
    for (const memberId of snapshots.flatMap((snapshot) => snapshot.memberIds ?? [])) userIds.add(memberId)
    const users = await this.deps.users.resolve(session, [...userIds], { refresh: true })
    return this.compose(session, { users, authorIds: [...userIds], forced: userIds, snapshots, ops: [] })
  }

  private async container(
    session: SlackTokenSession,
    channelId: string,
    mirrored: MirroredChannel | null,
    snapshotMembers: boolean
  ): Promise<ContainerState> {
    const fromMirror = (): ContainerState =>
      mirrored ? { conversation: mirrored, snapshot: null } : { skip: "conversation_not_visible" }
    if (mirrored && !snapshotMembers && this.deps.channels.isFresh(mirrored)) return fromMirror()

    const snapshot = await this.deps.channels.snapshot(session, channelId)
    if (!snapshot) return fromMirror()
    return { conversation: snapshot.conversation, snapshot }
  }

  private compose(
    session: SlackTokenSession,
    params: {
      users: Map<string, MirroredUser>
      authorIds: string[]
      forced: Set<string>
      snapshots: ChannelSnapshot[]
      ops: IngestOp[]
    }
  ): IngestPlan {
    const { users, forced } = params
    const authors: MirroredUser[] = []
    for (const slackUserId of new Set(params.authorIds)) {
      const user = users.get(slackUserId)
      if (!user || user.isBot) continue
      if (forced.has(slackUserId) || user.deliveredVersion < user.updatedVersion) authors.push(user)
    }
    const isPerson = (slackUserId: string) => users.get(slackUserId)?.isBot === false
    const containerOps = params.snapshots.flatMap((snapshot) => [
      containerUpsertOp(snapshot.conversation, snapshot.version),
      ...(snapshot.memberIds === null
        ? []
        : [membersSetOp(snapshot.conversation.channelId, snapshot.memberIds.filter(isPerson), snapshot.version)]),
    ])
    const deadTokens = session.takeDeadTokens()
    const occurredAt = new Date().toISOString()
    return {
      ops: [
        ...authors.map(authorUpsertOp),
        ...containerOps,
        ...params.ops,
        ...deadTokens.map(
          ({ slackUserId }): IngestOp => ({ op: "user.revoke_keys", externalId: slackUserId, occurredAt })
        ),
      ],
      acked: {
        authors: authors.map((user) => ({ slackUserId: user.slackUserId, version: user.updatedVersion })),
        channels: params.snapshots,
        retiredTokens: deadTokens,
      },
    }
  }
}
