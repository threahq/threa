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

/** Mirror writes that become true only once memory has acknowledged the plan's ops. */
export interface AckEffects {
  authors: Array<{ slackUserId: string; version: number }>
  channels: ChannelSnapshot[]
  /** Dead tokens that go once their user's `user.revoke_keys` is acknowledged, unless the user installed again. */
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

/**
 * Turns Slack data into ingest ops, reading from Slack only what the mirror lacks. One owner for "Slack message →
 * ops": the event worker passes a single event's message, the reconciler a page of history, and both get the same ops
 * and versions for the same state.
 */
export class IngestPlanner {
  constructor(
    private readonly deps: {
      users: UserMirror
      channels: ChannelMirror
      installation: InstallationMirror
      channelAllowlist: ChannelAllowlist
    }
  ) {}

  /**
   * Ops for messages of one conversation: each kept message's `message.upsert`, preceded by the `author.upsert`s
   * memory is owed for their authors and mentioned users, and by the container (and, unless public, its members)
   * when the mirror has not delivered it in the last six hours or `snapshotMembers` asks for a fresh snapshot. A
   * `tombstone` (a deleted thread parent, see `isTombstone`) becomes its message's delete at the bridge clock. In a
   * conversation memory has switched off only the deletes are planned, and every kept message is `conversation_off`.
   * `plan` is null when no message is kept; `skipped` says why each other message was left out.
   */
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
    if (mirrored?.memoryOff) {
      skipped.push(...kept.map(({ message }) => ({ ts: message.ts, reason: "conversation_off" })))
      if (deleteOps.length === 0) return { plan: null, skipped }
      const plan = this.compose(session, {
        users: new Map(),
        authorIds: [],
        forced: new Set(),
        snapshots: [],
        ops: deleteOps,
      })
      return { plan, skipped }
    }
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
    // Slack shows a non-member only "private channel", so another conversation's name is used only while it is public.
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

  /** A fresh member snapshot of a non-public conversation, for a join or leave. */
  planMembers(session: SlackTokenSession, channelId: string): Promise<PlanResult> {
    return this.planSnapshot(session, channelId, { publicSkips: true })
  }

  /**
   * A conversation read again whatever the mirror holds: its container and, unless public, its members. For a change
   * the mirror cannot know about, such as a channel made private or public.
   */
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
      // No installed member is left to read who is in it, so nobody may read it in memory until one is back, and the
      // first read after that takes a snapshot.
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

  /** A profile change: the mirror takes it first (which notices a reactivation), then memory gets the author. */
  async planAuthor(session: SlackTokenSession, user: SlackUser): Promise<PlanResult> {
    if (user.is_bot) return { kind: "skip", reason: "bot_user" }
    await this.deps.users.record([user])
    const users = await this.deps.users.find([user.id])
    return {
      kind: "deliver",
      plan: this.compose(session, { users, authorIds: [user.id], forced: new Set([user.id]), snapshots: [], ops: [] }),
    }
  }

  /**
   * Profile changes of people memory already has, found by a directory sync rather than a `user_change` event (one
   * lost, a deactivation among them). Users memory never met wait until they author, are mentioned or join a
   * non-public conversation. Null when nobody changed.
   */
  async planChangedAuthors(session: SlackTokenSession): Promise<IngestPlan | null> {
    const users = await this.deps.users.listChangedSinceDelivery()
    if (users.size === 0) return null
    return this.compose(session, { users, authorIds: [...users.keys()], forced: new Set(), snapshots: [], ops: [] })
  }

  /** `user.revoke_keys` for the tokens Slack reported dead during work that produced no other plan; null if none. */
  planRevocations(session: SlackTokenSession): IngestPlan | null {
    const plan = this.compose(session, { users: new Map(), authorIds: [], forced: new Set(), snapshots: [], ops: [] })
    return plan.ops.length === 0 ? null : plan
  }

  /**
   * New member snapshots of every mirrored non-public conversation `slackUserId` is in, with that user's author op
   * ahead of them in the same batch: memory skips deactivated users in a snapshot, so the reactivation must land first.
   * Null when no such conversation is visible. A conversation mirrored before it left the allowlist is not read.
   */
  async planMemberSnapshots(session: SlackTokenSession, slackUserId: string): Promise<IngestPlan | null> {
    const snapshots: ChannelSnapshot[] = []
    for (const channel of await this.deps.channels.listNonPublic()) {
      if (!this.deps.channelAllowlist.allows(channel.channelId)) continue
      const snapshot = await this.deps.channels.snapshot(session, channel.channelId)
      if (snapshot?.memberIds?.includes(slackUserId)) snapshots.push(snapshot)
    }
    if (snapshots.length === 0) return null
    const memberIds = snapshots.flatMap((snapshot) => snapshot.memberIds ?? [])
    const users = await this.deps.users.resolve(session, memberIds)
    return this.compose(session, { users, authorIds: memberIds, forced: new Set([slackUserId]), snapshots, ops: [] })
  }

  /**
   * Memory rejected ops because it lacks a container, author or member the mirror believed delivered. Reads each of
   * them from Slack again and sends them unconditionally, so the caller can retry the rejected ops once behind them.
   */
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

  /**
   * Orders a plan's ops as memory applies them: the authors it is owed (or `forced`), the snapshots' containers and
   * member sets, the given ops, then a `user.revoke_keys` for each token Slack reported dead during the work. A member
   * set names only the users the mirror knows as people: memory refuses an unknown member, and bots are never authors.
   */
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
