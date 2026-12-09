import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { ActivityTypes, AuthorTypes, NotificationLevels, StreamTypes, Visibilities } from "@threahq/types"
import { ActivityRepository, ActivityService } from "../../src/features/activity"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { messageId, streamId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase } from "./setup"
import { getTestDatabaseTarget } from "../test-database"
import {
  TestClient,
  createChannel,
  createWorkspace,
  getUserId,
  joinStream,
  joinWorkspace,
  loginAs,
  sendMessage,
} from "../client"

describe("activity recipients", () => {
  let pool: Pool
  let activityService: ActivityService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    activityService = new ActivityService({ pool })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function workspaceWithUsers() {
    const ws = workspaceId()
    const owner = await addTestMember(pool, ws, `owner_${ws}`)
    const other = await addTestMember(pool, ws, `other_${ws}`)
    await WorkspaceRepository.insert(pool, {
      id: ws,
      name: "Recipients WS",
      slug: `recipients-${ws}`,
      createdBy: owner.id,
    })
    return { ws, owner: owner.id, other: other.id }
  }

  test("should not create a mention activity when the mentioned id is not a workspace user in a public stream", async () => {
    const { ws, owner } = await workspaceWithUsers()
    const foreign = await workspaceWithUsers()
    const channel = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: ws,
      type: StreamTypes.CHANNEL,
      slug: `c-${streamId().slice(-8).toLowerCase()}`,
      visibility: Visibilities.PUBLIC,
      createdBy: owner,
    })

    const activities = await activityService.processMessageMentions({
      workspaceId: ws,
      streamId: channel.id,
      messageId: messageId(),
      actorId: owner,
      actorType: AuthorTypes.USER,
      contentMarkdown: "hi @stranger",
      contentJson: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "hi " },
              { type: "mention", attrs: { id: foreign.other, slug: "stranger", mentionType: "user" } },
            ],
          },
        ],
      },
    })

    expect(activities.map((a) => a.userId)).toEqual([])
  })

  test("should not notify a direct thread member when they are not a member of the effective root", async () => {
    const { ws, owner, other } = await workspaceWithUsers()
    const root = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: ws,
      type: StreamTypes.CHANNEL,
      slug: `c-${streamId().slice(-8).toLowerCase()}`,
      visibility: Visibilities.PRIVATE,
      createdBy: owner,
    })
    await StreamMemberRepository.insert(pool, ws, root.id, owner)
    const thread = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: ws,
      type: StreamTypes.THREAD,
      displayName: "A thread",
      parentStreamId: root.id,
      rootStreamId: root.id,
      createdBy: owner,
    })
    await StreamMemberRepository.insert(pool, ws, thread.id, other)
    await StreamMemberRepository.update(pool, ws, thread.id, other, {
      notificationLevel: NotificationLevels.EVERYTHING,
    })

    const activities = await activityService.processMessageNotifications({
      workspaceId: ws,
      streamId: thread.id,
      messageId: messageId(),
      actorId: owner,
      actorType: AuthorTypes.USER,
      contentMarkdown: "private thread reply",
      excludeUserIds: new Set(),
    })

    expect(activities.map((a) => a.userId)).toEqual([])
  })

  test("should report not_pushable when the activity is a saved reminder", async () => {
    const { ws, owner } = await workspaceWithUsers()
    const scratchpad = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: ws,
      type: StreamTypes.SCRATCHPAD,
      visibility: Visibilities.PRIVATE,
      createdBy: owner,
    })
    await StreamMemberRepository.insert(pool, ws, scratchpad.id, owner)
    const reminder = await ActivityRepository.insert(pool, {
      workspaceId: ws,
      userId: owner,
      activityType: ActivityTypes.SAVED_REMINDER,
      streamId: scratchpad.id,
      messageId: null,
      actorId: owner,
      actorType: AuthorTypes.SYSTEM,
    })

    const resolution = await activityService.resolvePushSource({
      workspaceId: ws,
      userId: owner,
      activityId: reminder!.id,
      plannedStreamId: scratchpad.id,
    })

    expect(resolution).toEqual({ valid: false, reason: "not_pushable" })
  })

  test("should block a concurrent markAsRead until the publish transaction commits when findStillUnreadIds holds FOR SHARE", async () => {
    const { ws, owner, other } = await workspaceWithUsers()
    const activity = await ActivityRepository.insert(pool, {
      workspaceId: ws,
      userId: other,
      activityType: ActivityTypes.MENTION,
      streamId: streamId(),
      messageId: messageId(),
      actorId: owner,
      actorType: AuthorTypes.USER,
    })
    const publisher = await pool.connect()
    const reader = await pool.connect()
    let whileHeld: string
    try {
      await publisher.query("BEGIN")
      await ActivityRepository.findStillUnreadIds(publisher, ws, [activity!.id])
      await reader.query("SET lock_timeout = '200ms'")
      whileHeld = await ActivityRepository.markAsRead(reader, ws, other, activity!.id).then(
        () => "read",
        (error: { code?: string }) => error.code ?? "unknown"
      )
      await publisher.query("COMMIT")
    } finally {
      await publisher.query("ROLLBACK").catch(() => {})
      publisher.release()
      await reader.query("RESET lock_timeout")
      reader.release()
    }
    const afterCommit = await ActivityRepository.markAsRead(pool, ws, other, activity!.id)

    expect({ whileHeld, afterCommit }).toEqual({
      whileHeld: "55P03",
      afterCommit: { activityId: activity!.id, streamId: activity!.streamId },
    })
  })
})

describe("activity recipients through the outbox", () => {
  let pool: Pool

  beforeAll(() => {
    pool = new Pool({ connectionString: getTestDatabaseTarget().connectionUrl })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should not create a message activity for a user when they are mentioned in it", async () => {
    const runId = Math.random().toString(36).slice(2, 8)
    const author = new TestClient()
    const authorUser = await loginAs(author, `mention-author-${runId}@test.com`, "Mention Author")
    const ws = await createWorkspace(author, "Mention WS")
    const authorId = await getUserId(author, ws.id, authorUser.id)
    const channel = await createChannel(author, ws.id, `mention-${runId}`, "public")
    const mentioned = new TestClient()
    const mentionedUser = await loginAs(mentioned, `mentioned-${runId}@test.com`, "Mentioned")
    await joinWorkspace(mentioned, ws.id)
    await joinStream(mentioned, ws.id, channel.id)
    const mentionedId = await getUserId(mentioned, ws.id, mentionedUser.id)
    const level = await mentioned.post(`/api/workspaces/${ws.id}/streams/${channel.id}/notification-level`, {
      notificationLevel: NotificationLevels.EVERYTHING,
    })
    const message = await sendMessage(author, ws.id, channel.id, `hey [@mentioned](user:${mentionedId})`)
    const activityTypes = async (userId: string) => {
      const { rows } = await pool.query<{ activity_type: string }>(
        `SELECT activity_type FROM user_activity WHERE workspace_id = $1 AND user_id = $2 AND message_id = $3`,
        [ws.id, userId, message.id]
      )
      return rows.map((row) => row.activity_type).sort()
    }
    for (let attempt = 0; attempt < 300 && (await activityTypes(authorId)).length === 0; attempt++) {
      await new Promise((r) => setTimeout(r, 50))
    }

    expect({ levelStatus: level.status, activityTypes: await activityTypes(mentionedId) }).toEqual({
      levelStatus: 200,
      activityTypes: [ActivityTypes.MENTION],
    })
  })
})
