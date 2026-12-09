import type { Pool, PoolClient } from "pg"
import { ActivityRepository, type Activity, type ClearedActivity } from "./repository"
import { PeoplePurposes, peopleViewerForActor, UserRepository } from "../workspaces"
import {
  StreamRepository,
  StreamMemberRepository,
  StreamEventRepository,
  resolveNotificationLevelsForStream,
  usersReadThroughEffective,
  usersReadingWithoutMembership,
  checkStreamAccess,
  type Stream,
} from "../streams"
import { ARIADNE_AGENT_ID, PersonaRepository } from "../agents"
import { collectMentionActorRefs } from "@threahq/prosemirror"
import { BotRepository } from "../public-api"
import { MessageRepository } from "../messaging"
import { E2eStreamsRepository } from "../e2e-streams"
import { DocRepository } from "../docs"
import {
  NotificationLevels,
  StreamTypes,
  AuthorTypes,
  ActivityTypes,
  MENTION_BROADCAST_HERE,
  MENTION_BROADCAST_CHANNEL,
  getAvatarUrl,
  getBotAvatarUrl,
  getPersonaAvatarUrl,
  markdownLines,
  type JSONContent,
} from "@threahq/types"
import { withClient, withTransaction } from "../../db"
import { OutboxRepository, type ActivityReadOutboxPayload } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { truncateCodePoints } from "../../lib/truncate"

const ARIADNE_PUSH_ICON_URL = "/ariadne-192.png"

/** activity:read batches at most this many ids per event (mark-all is unbounded). */
const ACTIVITY_READ_EVENT_CHUNK = 500

interface ActivityServiceDeps {
  pool: Pool
}

/** Activity types whose delivery belongs to push; saved reminders push through `saved_reminder:fired`. */
const PUSHABLE_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  ActivityTypes.MENTION,
  ActivityTypes.MESSAGE,
  ActivityTypes.REACTION,
  ActivityTypes.MISSED_CALL,
  ActivityTypes.DOC_MENTION,
])

/** Message-anchored types whose content and unread state come from the message. */
const MESSAGE_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  ActivityTypes.MENTION,
  ActivityTypes.MESSAGE,
  ActivityTypes.REACTION,
])

/** Types a stream read watermark can clear; a reaction arrives after its message, so only `read_at` clears it. */
const WATERMARK_READ_ACTIVITY_TYPES: ReadonlySet<string> = new Set([ActivityTypes.MENTION, ActivityTypes.MESSAGE])

export type ActivityPushInvalidReason = "gone" | "not_pushable" | "read" | "sealed" | "access_lost" | "moved"

/** Current content and display context for one activity's push, derived fresh from its sources. */
export interface ActivityPushSource {
  activityId: string
  activityType: string
  streamId: string | null
  messageId: string | null
  /** Current message markdown; null when the type has no message or the message is end-to-end encrypted. */
  contentMarkdown: string | null
  encrypted: boolean
  /** The stream's root is end-to-end encrypted under the current policy, whatever the activity type. */
  e2eRooted: boolean
  streamName: string | null
  authorName: string | null
  authorAvatarUrl?: string
  emoji: string | null
  /** Missed-call mode (audio/video) carried from the row. */
  mode: string | null
}

export type ActivityPushResolution =
  | { valid: true; source: ActivityPushSource }
  | { valid: false; reason: ActivityPushInvalidReason }

export class ActivityService {
  private readonly pool: Pool

  constructor(deps: ActivityServiceDeps) {
    this.pool = deps.pool
  }

  async processMessageMentions(params: {
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    actorType: string
    /** For the activity row's content preview; mention detection reads contentJson. */
    contentMarkdown: string
    contentJson: JSONContent | null
  }): Promise<Activity[]> {
    const { workspaceId, streamId, messageId, actorId, actorType, contentMarkdown, contentJson } = params

    // Mentions resolve by the authoritative actor id on each mention node
    // (INV-64): `collectMentionActorRefs` reads `attrs.id`, whose prefix is the
    // actor kind — user ids notify directly (no slug lookup), broadcast
    // sentinels expand to their member sets. Null contentJson (events predating
    // it) means "no structural mentions".
    const refs = contentJson ? collectMentionActorRefs(contentJson) : []
    if (refs.length === 0) return []

    const mentionedUserIds = refs.filter((r) => r.actorType === "user").map((r) => r.actorId)
    const broadcastIds = refs.filter((r) => r.actorType === "broadcast").map((r) => r.actorId)
    // Persona/bot refs are dispatched to their agent/bot runtimes elsewhere;
    // they don't produce activity-feed rows here.
    if (mentionedUserIds.length === 0 && broadcastIds.length === 0) return []

    return withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return []

      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null

      // Threads inherit their root stream's type for @channel/@here eligibility.
      const effectiveType = rootStream?.type ?? stream.type

      const userIds = new Set<string>()
      const candidateIds = mentionedUserIds.filter((id) => id !== actorId)
      if (candidateIds.length > 0) {
        // The mention id rides in from contentJson, so confirm it's a real
        // workspace user (INV-8) before it can mint an activity row. A public
        // stream's filterByAccess grants read to everyone, so without this a
        // stale or forged `usr_…` id would notify a non-workspace user.
        const candidateUsers = await UserRepository.findByIds(client, workspaceId, candidateIds, {
          viewer: peopleViewerForActor(actorType, actorId),
          purpose: PeoplePurposes.TARGETABLE,
        })
        const workspaceUserIds = new Set(candidateUsers.map((user) => user.id))
        const validCandidateIds = candidateIds.filter((id) => workspaceUserIds.has(id))
        if (validCandidateIds.length > 0) {
          const eligible = await this.filterByAccess(client, workspaceId, stream, rootStream, validCandidateIds)
          for (const id of validCandidateIds) {
            if (eligible.has(id)) userIds.add(id)
          }
        }
      }

      if (broadcastIds.length > 0) {
        const broadcastUserIds = await this.resolveBroadcastTargets(
          client,
          workspaceId,
          broadcastIds,
          stream,
          rootStream,
          effectiveType
        )
        for (const id of broadcastUserIds) {
          userIds.add(id)
        }
      }

      userIds.delete(actorId)
      if (userIds.size === 0) return []

      const streamContext = resolveStreamContext(stream, rootStream)
      const contentPreview = truncateCodePoints(contentMarkdown, 200)
      const author = await this.resolveAuthor(client, workspaceId, actorId, actorType)

      const recipientIds = [...userIds]
      const readUserIds = await this.resolveAlreadyReadRecipients(
        client,
        workspaceId,
        streamId,
        messageId,
        recipientIds
      )

      return ActivityRepository.insertBatch(client, {
        workspaceId,
        userIds: recipientIds,
        activityType: ActivityTypes.MENTION,
        streamId,
        messageId,
        actorId,
        actorType,
        context: { contentPreview, ...author, ...streamContext },
        readUserIds,
      })
    })
  }

  /**
   * Create a self-activity row for the actor's own message, if the actor is a
   * workspace user. Self rows are inserted already read so the user sees their
   * own activity in the feed without inflating unread counts or triggering push.
   */
  async processSelfMessageActivity(params: {
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    actorType: string
    contentMarkdown: string
  }): Promise<Activity | null> {
    const { workspaceId, streamId, messageId, actorId, actorType, contentMarkdown } = params

    // Only user actors see their own activity — bots and personas don't have an Activity UI.
    if (actorType !== AuthorTypes.USER) return null

    return withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return null

      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null
      const streamContext = resolveStreamContext(stream, rootStream)
      const contentPreview = truncateCodePoints(contentMarkdown, 200)
      const author = await this.resolveAuthor(client, workspaceId, actorId, actorType)

      const rows = await ActivityRepository.insertBatch(client, {
        workspaceId,
        userIds: [actorId],
        activityType: ActivityTypes.MESSAGE,
        streamId,
        messageId,
        actorId,
        actorType,
        context: { contentPreview, ...author, ...streamContext },
        isSelf: true,
      })

      return rows[0] ?? null
    })
  }

  /**
   * Resolve broadcast mention sentinel ids (@channel, @here) to target user IDs.
   *
   * @channel — notifies all members of the root channel (or the channel itself if not in a thread).
   *            Only valid in channel-tree streams.
   * @here    — notifies direct members of the current stream.
   *            Valid in channel-tree and DM-tree streams.
   */
  private async resolveBroadcastTargets(
    client: PoolClient,
    workspaceId: string,
    broadcastIds: string[],
    stream: Stream,
    rootStream: Stream | null,
    effectiveType: string
  ): Promise<Set<string>> {
    const targetIds = new Set<string>()
    const memberCache = new Map<string, { memberId: string }[]>()

    const getMembers = async (streamId: string) => {
      if (!memberCache.has(streamId)) {
        memberCache.set(streamId, await StreamMemberRepository.list(client, workspaceId, { streamId }))
      }
      return memberCache.get(streamId)!
    }

    for (const id of broadcastIds) {
      if (id === MENTION_BROADCAST_CHANNEL) {
        if (effectiveType !== StreamTypes.CHANNEL) continue

        // Walk up from a thread to the root channel; @channel targets its members.
        const channelId = rootStream?.id ?? stream.id
        const members = await getMembers(channelId)
        for (const m of members) targetIds.add(m.memberId)
      } else if (id === MENTION_BROADCAST_HERE) {
        if (effectiveType !== StreamTypes.CHANNEL && effectiveType !== StreamTypes.DM) continue

        const members = await getMembers(stream.id)
        for (const m of members) targetIds.add(m.memberId)
      }
    }

    return targetIds
  }

  async processMessageNotifications(params: {
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    actorType: string
    contentMarkdown: string
    excludeUserIds: Set<string>
  }): Promise<Activity[]> {
    const { workspaceId, streamId, messageId, actorId, actorType, contentMarkdown, excludeUserIds } = params

    return withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return []

      const directMembers = await StreamMemberRepository.list(client, workspaceId, { streamId })
      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null
      const streamMembers = rootStream
        ? await this.resolveInheritedNotificationCandidates(client, workspaceId, stream, rootStream.id, directMembers)
        : directMembers
      if (streamMembers.length === 0) return []

      // Thread notification semantics inherit from the effective root, just as
      // access does (INV-62). DMs and scratchpads notify all non-muted members.
      const effectiveType = rootStream?.type ?? stream.type
      const isDirectStream = effectiveType === StreamTypes.DM || effectiveType === StreamTypes.SCRATCHPAD

      const streamContext = resolveStreamContext(stream, rootStream)
      const contentPreview = truncateCodePoints(contentMarkdown, 200)
      const author = await this.resolveAuthor(client, workspaceId, actorId, actorType)

      const resolved = await resolveNotificationLevelsForStream(client, stream, streamMembers)
      const eligibleUserIds = resolved
        .filter((row) => {
          if (row.memberId === actorId) return false
          if (excludeUserIds.has(row.memberId)) return false
          if (isDirectStream) {
            return row.effectiveLevel !== NotificationLevels.MUTED
          }
          return (
            row.effectiveLevel === NotificationLevels.ACTIVITY || row.effectiveLevel === NotificationLevels.EVERYTHING
          )
        })
        .map((row) => row.memberId)

      const readUserIds = await this.resolveAlreadyReadRecipients(
        client,
        workspaceId,
        streamId,
        messageId,
        eligibleUserIds
      )

      return ActivityRepository.insertBatch(client, {
        workspaceId,
        userIds: eligibleUserIds,
        activityType: ActivityTypes.MESSAGE,
        streamId,
        messageId,
        actorId,
        actorType,
        context: { contentPreview, ...author, ...streamContext },
        readUserIds,
      })
    })
  }

  /**
   * Build a thread's notification audience from effective-root membership while
   * retaining any explicit child-stream override. A direct thread membership
   * cannot grant access without root access (INV-62), so it never adds a candidate
   * on its own. Candidates without a child row carry a null level so the shared
   * resolver performs its normal ancestor cascade.
   */
  private async resolveInheritedNotificationCandidates(
    client: PoolClient,
    workspaceId: string,
    stream: Stream,
    rootStreamId: string,
    directMembers: Awaited<ReturnType<typeof StreamMemberRepository.list>>
  ): Promise<Awaited<ReturnType<typeof StreamMemberRepository.list>>> {
    const rootMembers = await StreamMemberRepository.list(client, workspaceId, { streamId: rootStreamId })
    const directByMemberId = new Map(directMembers.map((member) => [member.memberId, member]))

    return rootMembers.map((rootMember) => {
      const directMember = directByMemberId.get(rootMember.memberId)
      if (directMember) return directMember
      return {
        ...rootMember,
        streamId: stream.id,
        notificationLevel: null,
      }
    })
  }

  /**
   * Of `userIds`, which have already read past this message in the stream? Their
   * activity rows are born read (see {@link ActivityRepository.insertBatch}) so a
   * notification for a message the recipient has already read never lands as
   * unread — closing the race where the read-time clear runs before the async
   * activity row exists. Returns an empty set when the message has no event row
   * yet (nothing to compare against), leaving every recipient unread.
   *
   * Read truth is the effective frontier (read cutover): a `stream_read_state`
   * row wins when present — membership-agnostic, so access-without-membership
   * viewers (INV-62) are covered — and the membership column fills absent rows.
   * The recipient universe stays the caller's access-filtered set.
   */
  private async resolveAlreadyReadRecipients(
    client: PoolClient,
    workspaceId: string,
    streamId: string,
    messageId: string,
    userIds: string[]
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set()
    const messageEvent = await StreamEventRepository.findByMessageId(client, workspaceId, streamId, messageId)
    if (!messageEvent) return new Set()
    return usersReadThroughEffective(client, workspaceId, streamId, userIds, messageEvent.sequence)
  }

  /**
   * Create a "reaction" activity for the author of the reacted-to message.
   * Semantics mirror Slack/Discord: reactions notify the original author only,
   * not every stream watcher. Notifications respect the author's per-stream
   * notification level (ACTIVITY/EVERYTHING for channels, non-MUTED for direct).
   *
   * Also creates a self-row for the reactor so they can see their own reactions
   * in the Me feed.
   *
   * Returns both rows so the outbox handler can publish activity:created events.
   */
  async processReactionAdded(params: {
    workspaceId: string
    streamId: string
    messageId: string
    emoji: string
    actorId: string
    actorType: string
  }): Promise<Activity[]> {
    const { workspaceId, streamId, messageId, emoji, actorId, actorType } = params

    return withClient(this.pool, async (client) => {
      const message = await MessageRepository.findById(client, workspaceId, messageId)
      if (!message) return []

      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return []

      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null
      const streamContext = resolveStreamContext(stream, rootStream)
      const contentPreview = truncateCodePoints(message.contentMarkdown ?? "", 200)
      const actor = await this.resolveAuthor(client, workspaceId, actorId, actorType)

      const context = {
        contentPreview,
        ...actor,
        emoji,
        ...streamContext,
      }

      const activities: Activity[] = []

      // 1. Notify the message author — only for workspace users, and only if
      // they're not the reactor. Resolve via their actual stream membership so
      // explicit per-stream levels and ancestor inheritance are honored.
      if (message.authorType === AuthorTypes.USER && message.authorId && message.authorId !== actorId) {
        // eslint-disable-next-line threa/stream-membership-calls -- membership, not access: the author's notification level lives on their membership row
        const directAuthorMember = await StreamMemberRepository.findByStreamAndMember(
          client,
          workspaceId,
          streamId,
          message.authorId
        )
        const rootAuthorMember = rootStream
          ? // eslint-disable-next-line threa/stream-membership-calls -- membership, not access: the author's notification level lives on their membership row
            await StreamMemberRepository.findByStreamAndMember(client, workspaceId, rootStream.id, message.authorId)
          : null
        let authorMember = directAuthorMember
        if (rootStream) {
          authorMember = rootAuthorMember
            ? (directAuthorMember ?? {
                ...rootAuthorMember,
                streamId: stream.id,
                notificationLevel: null,
              })
            : null
        }
        if (authorMember) {
          const effectiveType = rootStream?.type ?? stream.type
          const isDirectStream = effectiveType === StreamTypes.DM || effectiveType === StreamTypes.SCRATCHPAD
          const resolved = await resolveNotificationLevelsForStream(client, stream, [authorMember])
          const level = resolved[0]?.effectiveLevel
          const shouldNotify =
            level !== undefined &&
            (isDirectStream
              ? level !== NotificationLevels.MUTED
              : level === NotificationLevels.ACTIVITY || level === NotificationLevels.EVERYTHING)

          if (shouldNotify) {
            const authorRows = await ActivityRepository.insertBatch(client, {
              workspaceId,
              userIds: [message.authorId],
              activityType: ActivityTypes.REACTION,
              streamId,
              messageId,
              actorId,
              actorType,
              context,
              emoji,
            })
            activities.push(...authorRows)
          }
        }
      }

      // 2. Self-row for the reactor (for the Me feed). Only workspace users have
      // a Me feed — personas/bots react without one, so skip the self-row for
      // non-user reactors (the author notification above still fires so the
      // human whose message was reacted to sees it).
      if (actorType === AuthorTypes.USER) {
        const selfRows = await ActivityRepository.insertBatch(client, {
          workspaceId,
          userIds: [actorId],
          activityType: ActivityTypes.REACTION,
          streamId,
          messageId,
          actorId,
          actorType,
          context,
          isSelf: true,
          emoji,
        })
        activities.push(...selfRows)
      }

      return activities
    })
  }

  /**
   * Remove the reaction activity rows that `processReactionAdded` created for
   * this exact (message, actor, emoji) triple. Other reactions from the same
   * actor on the same message are left intact.
   */
  async processReactionRemoved(params: {
    workspaceId: string
    messageId: string
    actorId: string
    emoji: string
  }): Promise<Activity[]> {
    return ActivityRepository.deleteReactionForEmoji(this.pool, params)
  }

  /**
   * Create an activity row when a saved-message reminder fires. The payload
   * already carries a resolved `SavedMessageView` so we can build the context
   * without additional DB lookups.
   *
   * Each save-then-remind lifecycle must produce its own feed row — saving,
   * firing, dismissing, re-saving, and re-firing the same message should not
   * silently upsert the older row. The dedup index explicitly excludes
   * `saved_reminder` (see migration 20260417200220) so the repository emits a
   * plain INSERT and every fire mints a distinct row. Single-delivery per
   * savedId is enforced at the service boundary via `reminder_sent_at IS NULL`.
   *
   * The savedId is stashed in `context` so the feed can link back to the
   * specific saved row if we ever want to.
   */
  async processSavedReminderFired(params: {
    workspaceId: string
    userId: string
    savedId: string
    /** Null for standalone (message-less) saved items. */
    streamId: string | null
    messageId: string | null
    /** Conversation the message was saved from; deep-links the feed row into the panel. */
    conversationId: string | null
    contentPreview: string | null
    streamName: string | null
  }): Promise<Activity[]> {
    const context: Record<string, unknown> = {
      savedId: params.savedId,
      conversationId: params.conversationId,
      contentPreview: params.contentPreview ?? "",
      streamName: params.streamName,
    }
    const row = await ActivityRepository.insert(this.pool, {
      workspaceId: params.workspaceId,
      userId: params.userId,
      activityType: ActivityTypes.SAVED_REMINDER,
      streamId: params.streamId,
      messageId: params.messageId,
      actorId: AuthorTypes.SYSTEM,
      actorType: AuthorTypes.SYSTEM,
      context,
    })
    return row ? [row] : []
  }

  /**
   * Batch-check which user IDs have access to a stream: readers without a membership row
   * (`usersReadingWithoutMembership`) plus, for the rest, one batch membership query.
   */
  private async filterByAccess(
    client: PoolClient,
    workspaceId: string,
    stream: Stream,
    rootStream: Stream | null,
    userIds: string[]
  ): Promise<Set<string>> {
    const accessStream = stream.rootStreamId ? rootStream : stream
    if (!accessStream) return new Set()

    const open = await usersReadingWithoutMembership(client, workspaceId, accessStream.visibility, userIds)
    const rest = userIds.filter((id) => !open.has(id))
    if (rest.length === 0) return open
    // eslint-disable-next-line threa/stream-membership-calls -- frozen hand-rolled access: listUsersWithStreamAccess would also admit doc-grant readers, a behavior change
    const members = await StreamMemberRepository.filterMemberIds(client, workspaceId, accessStream.id, rest)
    return new Set([...open, ...members])
  }

  /**
   * Display name plus the served avatar path (64px webp) for an activity's actor.
   * The avatar rides the activity context so the push payload can use it as the
   * notification icon without a second lookup at delivery time.
   */
  private async resolveAuthor(
    client: PoolClient,
    workspaceId: string,
    actorId: string,
    actorType: string
  ): Promise<{ authorName: string | null; authorAvatarUrl?: string }> {
    switch (actorType) {
      case AuthorTypes.USER: {
        const user = await UserRepository.findById(client, workspaceId, actorId)
        return { authorName: user?.name ?? null, authorAvatarUrl: getAvatarUrl(workspaceId, user?.avatarUrl, 64) }
      }
      case AuthorTypes.BOT: {
        const bot = await BotRepository.findById(client, workspaceId, actorId)
        return { authorName: bot?.name ?? null, authorAvatarUrl: getBotAvatarUrl(workspaceId, bot?.avatarUrl, 64) }
      }
      case AuthorTypes.PERSONA: {
        const persona = await PersonaRepository.findById(client, workspaceId, actorId)
        // Ariadne ships without an uploaded avatar; the app draws her SVG, the OS
        // notification needs a real image, so the hosted PNG stands in.
        const uploaded = getPersonaAvatarUrl(workspaceId, persona?.avatarUrl, 64)
        return {
          authorName: persona?.name ?? null,
          authorAvatarUrl: uploaded ?? (persona?.id === ARIADNE_AGENT_ID ? ARIADNE_PUSH_ICON_URL : undefined),
        }
      }
      case AuthorTypes.SYSTEM:
        return { authorName: "Threa" }
      default:
        return { authorName: null }
    }
  }

  /**
   * Create a member_added activity for a user who was added to a stream.
   * Behaves like a mention in the activity feed but does not trigger push.
   * Skipped for bot additions: bots don't consume the activity feed, so a
   * row keyed to a bot ID would be dead data.
   */
  async processMemberAdded(params: {
    workspaceId: string
    streamId: string
    memberId: string
    event: { id: string; payload: unknown; actorType?: string | null }
  }): Promise<Activity[]> {
    const { workspaceId, streamId, memberId, event } = params

    if (event.actorType === "bot") return []

    const payload =
      typeof event.payload === "object" && event.payload !== null ? (event.payload as Record<string, unknown>) : {}
    const addedBy = payload.addedBy
    if (typeof addedBy !== "string") {
      logger.warn({ eventId: event.id }, "processMemberAdded: missing addedBy, skipping")
      return []
    }
    // Events written before the adder's type was recorded were all user-added.
    const addedByType = payload.addedByType === AuthorTypes.BOT ? AuthorTypes.BOT : AuthorTypes.USER

    return withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return []

      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null
      const streamContext = resolveStreamContext(stream, rootStream)
      const actor = await this.resolveAuthor(client, workspaceId, addedBy, addedByType)

      const rows = await ActivityRepository.insertBatch(client, {
        workspaceId,
        userIds: [memberId],
        activityType: ActivityTypes.MEMBER_ADDED,
        streamId,
        messageId: event.id,
        actorId: addedBy,
        actorType: addedByType,
        context: { ...actor, ...streamContext },
      })

      return rows
    })
  }

  /**
   * Revalidate one activity for a (possibly delayed) push attempt, with content
   * rebuilt from current rows rather than the insert-time context snapshot. A
   * message move carries the activity row with it, hence `plannedStreamId`.
   */
  async resolvePushSource(params: {
    workspaceId: string
    userId: string
    activityId: string
    /** The activity's stream when the push was planned (`activity:created` payload). */
    plannedStreamId: string | null
  }): Promise<ActivityPushResolution> {
    const { workspaceId, userId, activityId, plannedStreamId } = params
    const invalid = (reason: ActivityPushInvalidReason): ActivityPushResolution => ({ valid: false, reason })

    return withClient(this.pool, async (client) => {
      const found = await ActivityRepository.findForUser(client, workspaceId, userId, activityId)
      if (!found) return invalid("gone")
      const { activity, streamSealed } = found
      if (activity.isSelf || !PUSHABLE_ACTIVITY_TYPES.has(activity.activityType)) return invalid("not_pushable")
      if (activity.readAt !== null) return invalid("read")
      if (streamSealed) return invalid("sealed")
      if (activity.streamId !== plannedStreamId) return invalid("moved")

      const stream = activity.streamId ? await checkStreamAccess(client, activity.streamId, workspaceId, userId) : null
      if (activity.streamId && !stream) return invalid("access_lost")

      const e2eRooted = stream
        ? (await E2eStreamsRepository.excludeE2eRootedStreamIds(client, [{ workspaceId, streamId: stream.id }]))
            .length === 0
        : false

      let contentMarkdown: string | null = null
      let encrypted = false
      if (stream && activity.messageId && MESSAGE_ACTIVITY_TYPES.has(activity.activityType)) {
        const message = (await MessageRepository.findByIds(client, workspaceId, [activity.messageId])).get(
          activity.messageId
        )
        if (!message || message.deletedAt !== null) return invalid("gone")
        if (message.streamId !== stream.id) return invalid("moved")

        if (WATERMARK_READ_ACTIVITY_TYPES.has(activity.activityType)) {
          const event = await StreamEventRepository.findByMessageId(client, workspaceId, stream.id, message.id)
          if (event) {
            const readers = await usersReadThroughEffective(client, workspaceId, stream.id, [userId], event.sequence)
            if (readers.has(userId)) return invalid("read")
          }
        }

        encrypted = e2eRooted || message.ciphertext !== null || message.e2eVersion !== null
        contentMarkdown = encrypted ? null : message.contentMarkdown
      }

      // A doc mention's `messageId` is the block that holds the mention.
      if (stream && activity.messageId && activity.activityType === ActivityTypes.DOC_MENTION) {
        const section = await DocRepository.findSection(client, workspaceId, stream.id, activity.messageId)
        if (!section) return invalid("gone")
        contentMarkdown = markdownLines(section.markdown)[0] ?? null
      }

      const author = await this.resolveAuthor(client, workspaceId, activity.actorId, activity.actorType)
      const mode = activity.context.mode
      return {
        valid: true,
        source: {
          activityId: activity.id,
          activityType: activity.activityType,
          streamId: activity.streamId,
          messageId: activity.messageId,
          contentMarkdown,
          encrypted,
          e2eRooted,
          streamName: stream ? resolvePushStreamName(activity.activityType, stream) : null,
          authorName: author.authorName,
          authorAvatarUrl: author.authorAvatarUrl,
          emoji: activity.emoji,
          mode: typeof mode === "string" ? mode : null,
        },
      }
    })
  }

  async listFeed(
    userId: string,
    workspaceId: string,
    opts?: { limit?: number; cursor?: string; unreadOnly?: boolean; mineOnly?: boolean; othersOnly?: boolean }
  ) {
    return ActivityRepository.listByUser(this.pool, userId, workspaceId, opts)
  }

  async getUnreadCounts(
    userId: string,
    workspaceId: string
  ): Promise<{ mentionsByStream: Map<string, number>; totalByStream: Map<string, number>; total: number }> {
    return ActivityRepository.countUnreadGrouped(this.pool, userId, workspaceId)
  }

  async getUnreadCountsForStream(
    userId: string,
    workspaceId: string,
    streamId: string
  ): Promise<{ mentionCount: number; totalCount: number }> {
    return ActivityRepository.countUnreadForStream(this.pool, userId, workspaceId, streamId)
  }

  async markAsRead(userId: string, workspaceId: string, activityId: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const cleared = await ActivityRepository.markAsRead(client, workspaceId, userId, activityId)
      if (!cleared) return
      // Per-row read: streamIds stays empty — dismissing a stream-wide push
      // banner here could hide sibling unread rows it still represents.
      await this.emitActivityRead(client, workspaceId, userId, [cleared], false)
    })
  }

  async markStreamActivityAsRead(userId: string, workspaceId: string, streamId: string): Promise<void> {
    await withTransaction(this.pool, (client) =>
      this.markStreamActivityAsReadInTransaction(client, userId, workspaceId, streamId)
    )
  }

  async markStreamActivityAsReadInTransaction(
    client: PoolClient,
    userId: string,
    workspaceId: string,
    streamId: string
  ): Promise<void> {
    const cleared = await ActivityRepository.markStreamAsRead(client, workspaceId, userId, streamId)
    if (cleared.length === 0) return
    logger.debug({ userId, streamId, count: cleared.length }, "Marked stream activity as read")
    await this.emitActivityRead(client, workspaceId, userId, cleared, true)
  }

  /**
   * Mark activity read for a batch of streams inside the caller's transaction —
   * `clearInbox`'s companion to `markStreamActivityAsRead` (INV-35): a cleared/advanced stream can carry
   * an unread mention that a bare read-frontier advance never touches, so the
   * badge would otherwise resurrect on the next bootstrap.
   */
  async markStreamsAsReadInTransaction(
    client: PoolClient,
    userId: string,
    workspaceId: string,
    streamIds: string[]
  ): Promise<void> {
    if (streamIds.length === 0) return
    const cleared = await ActivityRepository.markStreamsAsRead(client, workspaceId, userId, streamIds)
    if (cleared.length === 0) return
    logger.debug({ userId, workspaceId, streamIds, count: cleared.length }, "Marked streams' activity as read")
    await this.emitActivityRead(client, workspaceId, userId, cleared, true)
  }

  async markAllAsRead(userId: string, workspaceId: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const cleared = await ActivityRepository.markAllAsRead(client, workspaceId, userId)
      if (cleared.length === 0) return
      logger.debug({ userId, workspaceId, count: cleared.length }, "Marked all activity as read")
      await this.emitActivityRead(client, workspaceId, userId, cleared, true)
    })
  }

  /**
   * Emit activity:read for the flipped rows, chunked so a mark-all (unbounded
   * server state) can't produce an oversized socket/sync-log payload. Same
   * transaction as the UPDATE (INV-4/7): the event exists iff the rows flipped.
   * `includeStreamIds` populates the distinct non-null streams (stream/all
   * scope — drives push-banner dismissal on other devices); per-row reads pass
   * false so their banners stay.
   */
  private async emitActivityRead(
    client: PoolClient,
    workspaceId: string,
    userId: string,
    cleared: ClearedActivity[],
    includeStreamIds: boolean
  ): Promise<void> {
    // One insertMany for every chunk: a single statement instead of a round
    // trip per chunk, shortening the transaction that holds the read's row
    // locks (matters for an unbounded mark-all).
    const entries: Array<{ eventType: "activity:read"; payload: ActivityReadOutboxPayload }> = []
    for (let i = 0; i < cleared.length; i += ACTIVITY_READ_EVENT_CHUNK) {
      const chunk = cleared.slice(i, i + ACTIVITY_READ_EVENT_CHUNK)
      const streamIds = includeStreamIds
        ? [...new Set(chunk.flatMap((row) => (row.streamId ? [row.streamId] : [])))]
        : []
      entries.push({
        eventType: "activity:read",
        payload: {
          workspaceId,
          targetUserId: userId,
          activityIds: chunk.map((row) => row.activityId),
          streamIds,
        },
      })
    }
    await OutboxRepository.insertMany(client, entries)
  }
}

function resolveStreamName(stream: Stream): string | null {
  if (stream.type === StreamTypes.CHANNEL && stream.slug) return `#${stream.slug}`
  return stream.displayName ?? null
}

function resolvePushStreamName(activityType: string, stream: Stream): string | null {
  // Missed calls keep the label the calls feature writes: display name, else the bare slug.
  if (activityType === ActivityTypes.MISSED_CALL) return stream.displayName ?? stream.slug ?? null
  return resolveStreamName(stream)
}

interface StreamContext {
  streamName: string | null
  rootStreamId?: string
  parentStreamName?: string | null
}

function resolveStreamContext(stream: Stream, rootStream: Stream | null): StreamContext {
  if (!stream.rootStreamId) return { streamName: resolveStreamName(stream) }

  return {
    streamName: resolveStreamName(stream),
    rootStreamId: stream.rootStreamId,
    parentStreamName: rootStream ? resolveStreamName(rootStream) : undefined,
  }
}
