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

const ACTIVITY_READ_EVENT_CHUNK = 500

interface ActivityServiceDeps {
  pool: Pool
}

const PUSHABLE_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  ActivityTypes.MENTION,
  ActivityTypes.MESSAGE,
  ActivityTypes.REACTION,
  ActivityTypes.MISSED_CALL,
  ActivityTypes.DOC_MENTION,
])

const MESSAGE_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  ActivityTypes.MENTION,
  ActivityTypes.MESSAGE,
  ActivityTypes.REACTION,
])

const WATERMARK_READ_ACTIVITY_TYPES: ReadonlySet<string> = new Set([ActivityTypes.MENTION, ActivityTypes.MESSAGE])

export type ActivityPushInvalidReason = "gone" | "not_pushable" | "read" | "sealed" | "access_lost" | "moved"

export interface ActivityPushSource {
  activityId: string
  activityType: string
  streamId: string | null
  messageId: string | null
  contentMarkdown: string | null
  encrypted: boolean
  e2eRooted: boolean
  streamName: string | null
  authorName: string | null
  authorAvatarUrl?: string
  emoji: string | null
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
    contentMarkdown: string
    contentJson: JSONContent | null
  }): Promise<Activity[]> {
    const { workspaceId, streamId, messageId, actorId, actorType, contentMarkdown, contentJson } = params

    const refs = contentJson ? collectMentionActorRefs(contentJson) : []
    if (refs.length === 0) return []

    const mentionedUserIds = refs.filter((r) => r.actorType === "user").map((r) => r.actorId)
    const broadcastIds = refs.filter((r) => r.actorType === "broadcast").map((r) => r.actorId)
    if (mentionedUserIds.length === 0 && broadcastIds.length === 0) return []

    return withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) return []

      const rootStream = stream.rootStreamId
        ? await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
        : null

      const effectiveType = rootStream?.type ?? stream.type

      const userIds = new Set<string>()
      const candidateIds = mentionedUserIds.filter((id) => id !== actorId)
      if (candidateIds.length > 0) {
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

  async processSelfMessageActivity(params: {
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    actorType: string
    contentMarkdown: string
  }): Promise<Activity | null> {
    const { workspaceId, streamId, messageId, actorId, actorType, contentMarkdown } = params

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

  async processReactionRemoved(params: {
    workspaceId: string
    messageId: string
    actorId: string
    emoji: string
  }): Promise<Activity[]> {
    return ActivityRepository.deleteReactionForEmoji(this.pool, params)
  }

  async processSavedReminderFired(params: {
    workspaceId: string
    userId: string
    savedId: string
    streamId: string | null
    messageId: string | null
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

  async resolvePushSource(params: {
    workspaceId: string
    userId: string
    activityId: string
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
    const activities = await ActivityRepository.listByUser(this.pool, userId, workspaceId, opts)
    const messageIds = activities.flatMap((activity) => activity.messageId ?? [])
    const deletedAtById = await MessageRepository.findDeletedAt(this.pool, workspaceId, messageIds)
    return activities.map((activity) =>
      activity.messageId && deletedAtById.has(activity.messageId)
        ? { ...activity, context: { ...activity.context, contentPreview: "" } }
        : activity
    )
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

  private async emitActivityRead(
    client: PoolClient,
    workspaceId: string,
    userId: string,
    cleared: ClearedActivity[],
    includeStreamIds: boolean
  ): Promise<void> {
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
