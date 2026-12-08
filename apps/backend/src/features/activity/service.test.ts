import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import {
  ActivityTypes,
  AuthorTypes,
  CompanionModes,
  MENTION_BROADCAST_HERE,
  NotificationLevels,
  StreamTypes,
  Visibilities,
} from "@threahq/types"
import { ActivityService } from "./service"
import { ActivityRepository } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import { UserRepository } from "../workspaces"
import * as workspacesBarrel from "../workspaces"
import {
  StreamRepository,
  StreamMemberRepository,
  StreamEventRepository,
  resolveNotificationLevelsForStream,
} from "../streams"
import * as streamsBarrel from "../streams"
import { MessageRepository } from "../messaging"
import * as dbModule from "../../db"
import type { Stream } from "../streams"
import type { Activity } from "./repository"

const WORKSPACE_ID = `ws_test`
const STREAM_ID = `stream_test`
const MESSAGE_ID = `msg_test`
const USER_ID = `usr_actor`
const TARGET_USER_ID = `usr_target`

function fakeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: STREAM_ID,
    workspaceId: WORKSPACE_ID,
    type: StreamTypes.DM,
    displayName: "Test DM",
    slug: null,
    description: null,
    descriptionJson: null,
    visibility: Visibilities.PRIVATE,
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    replyCount: 0,
    lastReplyAt: null,
    companionMode: CompanionModes.OFF,
    companionPersonaId: null,
    originWorkspaceId: null,
    createdBy: USER_ID,
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt: null,
    disconnectedAt: null,
    ...overrides,
  }
}

function fakeActivity(context: Record<string, unknown>): Activity[] {
  return [
    {
      id: "act_1",
      workspaceId: WORKSPACE_ID,
      userId: TARGET_USER_ID,
      activityType: "message",
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      context,
      readAt: null,
      createdAt: new Date(),
      isSelf: false,
      emoji: null,
    },
  ]
}

function setupService() {
  spyOn(dbModule, "withClient").mockImplementation(async (_pool: any, fn: any) => fn({} as any))
  // Born-read lookups default to "no resolvable message event / nobody caught
  // up", so recipients insert unread as before; born-read tests override these.
  spyOn(StreamEventRepository, "findByMessageId").mockResolvedValue(null)
  spyOn(streamsBarrel, "usersReadThroughEffective").mockResolvedValue(new Set())
  // Every candidate holds browse, so public streams read without membership.
  spyOn(workspacesBarrel, "findUserIdsWithoutBrowse").mockResolvedValue(new Set())

  return new ActivityService({ pool: {} as any })
}

describe("ActivityService author name resolution", () => {
  afterEach(() => {
    mock.restore()
  })

  it("resolves user author name and avatar path from UserRepository", async () => {
    const service = setupService()
    const stream = fakeStream()

    spyOn(StreamRepository, "findById").mockResolvedValue(stream)
    spyOn(StreamMemberRepository, "list").mockResolvedValue([{ memberId: TARGET_USER_ID }] as any)
    spyOn(resolveNotificationLevelsForStream as any, "call" as any)
    // Mock resolveNotificationLevelsForStream — it's a standalone function, so mock the module import
    const resolveModule = await import("../streams")
    spyOn(resolveModule, "resolveNotificationLevelsForStream").mockResolvedValue([
      { memberId: TARGET_USER_ID, effectiveLevel: NotificationLevels.ACTIVITY },
    ] as any)

    spyOn(UserRepository, "findById").mockResolvedValue({
      id: USER_ID,
      name: "Alice",
      workspaceId: WORKSPACE_ID,
      workosUserId: "workos_1",
      email: "alice@test.com",
      role: "owner",
      slug: "alice",
      description: null,
      avatarUrl: `avatars/${WORKSPACE_ID}/${USER_ID}/1700`,
      timezone: null,
      locale: null,
      pronouns: null,
      phone: null,
      githubUsername: null,
      statusEmoji: null,
      statusText: null,
      statusExpiresAt: null,
      statusPausesNotifications: false,
      notificationsPausedUntil: null,
      notificationsPausedIndefinitely: false,
      setupCompleted: true,
      joinedAt: new Date(),
      originWorkspaceId: null,
    })

    let capturedContext: Record<string, unknown> | undefined
    spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) => {
      capturedContext = params.context
      return fakeActivity(params.context)
    })

    await service.processMessageNotifications({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "hello",
      excludeUserIds: new Set(),
    })

    expect(capturedContext).toMatchObject({
      authorName: "Alice",
      authorAvatarUrl: `/api/workspaces/${WORKSPACE_ID}/users/${USER_ID}/avatar/1700.64.webp`,
    })
    expect(UserRepository.findById).toHaveBeenCalled()
  })
})

describe("ActivityService inherited thread notifications", () => {
  afterEach(() => {
    mock.restore()
  })

  it("notifies effective-root members without direct thread membership", async () => {
    const service = setupService()
    const rootId = "stream_root"
    const thread = fakeStream({
      type: StreamTypes.THREAD,
      parentStreamId: rootId,
      rootStreamId: rootId,
    })
    const root = fakeStream({ id: rootId, type: StreamTypes.CHANNEL })

    spyOn(StreamRepository, "findById").mockResolvedValueOnce(thread).mockResolvedValueOnce(root)
    spyOn(StreamMemberRepository, "list")
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          streamId: rootId,
          memberId: TARGET_USER_ID,
          notificationLevel: NotificationLevels.EVERYTHING,
          joinedAt: new Date(),
        },
      ])
    const resolveModule = await import("../streams")
    spyOn(resolveModule, "resolveNotificationLevelsForStream").mockImplementation(async (_db, _stream, members) => {
      expect(members).toEqual([
        expect.objectContaining({
          streamId: STREAM_ID,
          memberId: TARGET_USER_ID,
          notificationLevel: null,
        }),
      ])
      return [{ memberId: TARGET_USER_ID, effectiveLevel: NotificationLevels.ACTIVITY, source: "inherited" }]
    })
    spyOn(UserRepository, "findById").mockResolvedValue({ id: USER_ID, name: "Alice" } as any)
    const insertBatch = spyOn(ActivityRepository, "insertBatch").mockResolvedValue([])

    await service.processMessageNotifications({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "thread reply",
      excludeUserIds: new Set(),
    })

    expect(insertBatch).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ userIds: [TARGET_USER_ID], streamId: STREAM_ID })
    )
  })
})

describe("ActivityService born-read for already-read recipients", () => {
  afterEach(() => {
    mock.restore()
  })

  it("passes only caught-up recipients to insertBatch as readUserIds", async () => {
    const service = setupService()
    const stream = fakeStream()
    const BEHIND_USER_ID = "usr_behind"

    spyOn(StreamRepository, "findById").mockResolvedValue(stream)
    spyOn(StreamMemberRepository, "list").mockResolvedValue([
      { memberId: TARGET_USER_ID },
      { memberId: BEHIND_USER_ID },
    ] as any)
    const resolveModule = await import("../streams")
    spyOn(resolveModule, "resolveNotificationLevelsForStream").mockResolvedValue([
      { memberId: TARGET_USER_ID, effectiveLevel: NotificationLevels.ACTIVITY },
      { memberId: BEHIND_USER_ID, effectiveLevel: NotificationLevels.ACTIVITY },
    ] as any)
    spyOn(UserRepository, "findById").mockResolvedValue({ id: USER_ID, name: "Alice" } as any)

    // The message resolves to sequence 50; TARGET has read through it, BEHIND hasn't.
    ;(StreamEventRepository.findByMessageId as any).mockResolvedValue({ id: "evt_msg", sequence: 50n })
    // Born-read reads the EFFECTIVE frontier (read cutover): read-state row
    // first, membership fallback for absent rows — same candidate universe.
    ;(streamsBarrel.usersReadThroughEffective as any).mockResolvedValue(new Set([TARGET_USER_ID]))

    let captured: { userIds?: string[]; readUserIds?: ReadonlySet<string> } = {}
    spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) => {
      captured = { userIds: params.userIds, readUserIds: params.readUserIds }
      return []
    })

    await service.processMessageNotifications({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "hello",
      excludeUserIds: new Set(),
    })

    expect(captured.userIds).toEqual([TARGET_USER_ID, BEHIND_USER_ID])
    expect(captured.readUserIds && [...captured.readUserIds]).toEqual([TARGET_USER_ID])
    expect(StreamEventRepository.findByMessageId).toHaveBeenCalledWith({}, WORKSPACE_ID, STREAM_ID, MESSAGE_ID)
    expect(streamsBarrel.usersReadThroughEffective).toHaveBeenCalledWith(
      {},
      WORKSPACE_ID,
      STREAM_ID,
      [TARGET_USER_ID, BEHIND_USER_ID],
      50n
    )
  })
})

describe("ActivityService.processSelfMessageActivity", () => {
  afterEach(() => {
    mock.restore()
  })
})

describe("ActivityService.processReactionAdded", () => {
  afterEach(() => {
    mock.restore()
  })

  const MESSAGE_AUTHOR_ID = "usr_author"
  const REACTOR_ID = "usr_reactor"

  function fakeMessage(overrides: Partial<any> = {}) {
    return {
      id: MESSAGE_ID,
      streamId: STREAM_ID,
      authorId: MESSAGE_AUTHOR_ID,
      authorType: AuthorTypes.USER,
      contentMarkdown: "the original message",
      contentJson: {},
      sequence: 1n,
      createdAt: new Date(),
      deletedAt: null,
      reactions: {},
      ...overrides,
    }
  }

  it("creates a notification row for the message author and a self-row for the reactor", async () => {
    const service = setupService()
    const stream = fakeStream({ type: StreamTypes.CHANNEL, visibility: Visibilities.PUBLIC })

    const findMessage = spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage() as any)
    spyOn(StreamRepository, "findById").mockResolvedValue(stream)
    spyOn(UserRepository, "findById").mockResolvedValue({
      id: REACTOR_ID,
      name: "Bob",
      avatarUrl: `avatars/${WORKSPACE_ID}/${REACTOR_ID}/1700`,
    } as any)
    const findAuthorMember = spyOn(StreamMemberRepository, "findByStreamAndMember").mockResolvedValue({
      memberId: MESSAGE_AUTHOR_ID,
    } as any)
    const resolveModule = await import("../streams")
    spyOn(resolveModule, "resolveNotificationLevelsForStream").mockResolvedValue([
      { memberId: MESSAGE_AUTHOR_ID, effectiveLevel: NotificationLevels.ACTIVITY },
    ] as any)

    const calls: any[] = []
    spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) => {
      calls.push(params)
      return params.userIds.map((uid: string) => ({
        ...fakeActivity(params.context)[0],
        userId: uid,
        isSelf: params.isSelf ?? false,
        emoji: params.emoji ?? null,
        activityType: params.activityType,
      }))
    })

    const activities = await service.processReactionAdded({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      emoji: ":eyes:",
      actorId: REACTOR_ID,
      actorType: AuthorTypes.USER,
    })

    expect(activities.length).toBe(2)
    expect(calls).toHaveLength(2)
    expect(findMessage).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, MESSAGE_ID)
    expect(findAuthorMember).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, STREAM_ID, MESSAGE_AUTHOR_ID)

    const authorCall = calls.find((c) => c.userIds[0] === MESSAGE_AUTHOR_ID)
    expect(authorCall).toBeDefined()
    expect(authorCall.activityType).toBe(ActivityTypes.REACTION)
    expect(authorCall.isSelf).toBeFalsy()
    expect(authorCall.emoji).toBe(":eyes:")
    expect(authorCall.context).toMatchObject({
      authorName: "Bob",
      authorAvatarUrl: `/api/workspaces/${WORKSPACE_ID}/users/${REACTOR_ID}/avatar/1700.64.webp`,
    })

    const selfCall = calls.find((c) => c.userIds[0] === REACTOR_ID)
    expect(selfCall).toBeDefined()
    expect(selfCall.isSelf).toBe(true)
    expect(selfCall.emoji).toBe(":eyes:")
  })

  it("skips author notification when author has muted the stream", async () => {
    const service = setupService()
    const stream = fakeStream({ type: StreamTypes.CHANNEL, visibility: Visibilities.PUBLIC })

    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage() as any)
    spyOn(StreamRepository, "findById").mockResolvedValue(stream)
    spyOn(UserRepository, "findById").mockResolvedValue({ id: REACTOR_ID, name: "Bob" } as any)
    spyOn(StreamMemberRepository, "findByStreamAndMember").mockResolvedValue({
      memberId: MESSAGE_AUTHOR_ID,
    } as any)
    const resolveModule = await import("../streams")
    spyOn(resolveModule, "resolveNotificationLevelsForStream").mockResolvedValue([
      { memberId: MESSAGE_AUTHOR_ID, effectiveLevel: NotificationLevels.MUTED },
    ] as any)

    const calls: any[] = []
    spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) => {
      calls.push(params)
      return params.userIds.map((uid: string) => ({
        ...fakeActivity(params.context)[0],
        userId: uid,
        isSelf: params.isSelf ?? false,
      }))
    })

    await service.processReactionAdded({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      emoji: "👀",
      actorId: REACTOR_ID,
      actorType: AuthorTypes.USER,
    })

    // MUTED → no author notification. Self-row still created.
    expect(calls).toHaveLength(1)
    expect(calls[0].isSelf).toBe(true)
  })
})

describe("ActivityService.processSavedReminderFired", () => {
  afterEach(() => {
    mock.restore()
  })
})

describe("ActivityService mention extraction", () => {
  afterEach(() => {
    mock.restore()
  })

  function mentionDoc(...userIds: string[]) {
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: userIds.flatMap((id, i) => [
            { type: "text", text: i === 0 ? "hey " : " and " },
            { type: "mention", attrs: { id, slug: `slug-${i}`, mentionType: "user" } },
          ]),
        },
      ],
    }
  }

  it("creates mention activities from resolved user ids on mention nodes, deduped (INV-64)", async () => {
    const service = setupService()
    // Public stream → filterByAccess passes all candidates without a member lookup.
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream({ visibility: Visibilities.PUBLIC }))
    const findBySlugs = spyOn(UserRepository, "findBySlugs").mockResolvedValue([] as any)
    // The mention id is validated against the workspace before it can notify (INV-8).
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: TARGET_USER_ID }] as any)
    spyOn(UserRepository, "findById").mockResolvedValue({ id: USER_ID, name: "Alice" } as any)
    const insertBatch = spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) =>
      fakeActivity(params.context)
    )

    const activities = await service.processMessageMentions({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "hey @target and @target",
      // Same id mentioned twice → deduped to a single activity row.
      contentJson: mentionDoc(TARGET_USER_ID, TARGET_USER_ID),
    })

    expect(activities).toHaveLength(1)
    // No slug lookup — the mention node's id is the authoritative reference.
    expect(findBySlugs).not.toHaveBeenCalled()
    expect(insertBatch.mock.calls[0][1]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      userIds: [TARGET_USER_ID],
      activityType: ActivityTypes.MENTION,
    })
  })

  it("should notify only stream members when a private-stream mention names a non-member", async () => {
    const service = setupService()
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: TARGET_USER_ID }, { id: "usr_outsider" }] as any)
    spyOn(UserRepository, "findById").mockResolvedValue({ id: USER_ID, name: "Alice" } as any)
    const filterMemberIds = spyOn(StreamMemberRepository, "filterMemberIds").mockResolvedValue(
      new Set([TARGET_USER_ID])
    )
    const insertBatch = spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) =>
      fakeActivity(params.context)
    )

    await service.processMessageMentions({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "hey @target and @outsider",
      contentJson: mentionDoc(TARGET_USER_ID, "usr_outsider"),
    })

    expect(filterMemberIds).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, STREAM_ID, [
      TARGET_USER_ID,
      "usr_outsider",
    ])
    expect(insertBatch.mock.calls[0][1]).toMatchObject({ userIds: [TARGET_USER_ID] })
  })

  it("resolves broadcast mention nodes (@here) to direct stream members", async () => {
    const service = setupService()
    spyOn(StreamRepository, "findById").mockResolvedValue(
      fakeStream({ type: StreamTypes.CHANNEL, visibility: Visibilities.PUBLIC })
    )
    spyOn(StreamMemberRepository, "list").mockResolvedValue([
      { memberId: TARGET_USER_ID },
      { memberId: USER_ID },
    ] as any)
    spyOn(UserRepository, "findById").mockResolvedValue({ id: USER_ID, name: "Alice" } as any)
    const insertBatch = spyOn(ActivityRepository, "insertBatch").mockImplementation(async (_db: any, params: any) =>
      fakeActivity(params.context)
    )

    await service.processMessageMentions({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      messageId: MESSAGE_ID,
      actorId: USER_ID,
      actorType: AuthorTypes.USER,
      contentMarkdown: "heads up @here",
      contentJson: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "heads up " },
              { type: "mention", attrs: { id: MENTION_BROADCAST_HERE, slug: "here", mentionType: "broadcast" } },
            ],
          },
        ],
      },
    })

    // The actor is excluded; the remaining direct member gets the mention row.
    expect(insertBatch.mock.calls[0][1]).toMatchObject({
      userIds: [TARGET_USER_ID],
      activityType: ActivityTypes.MENTION,
    })
  })
})

describe("ActivityService activity:read emission", () => {
  afterEach(() => {
    mock.restore()
  })

  function setupEmit() {
    const clients: unknown[] = []
    spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => {
      const client = { tag: "tx-client" }
      clients.push(client)
      return fn(client)
    })
    const insertManySpy = spyOn(OutboxRepository, "insertMany").mockResolvedValue([] as any)
    const service = new ActivityService({ pool: {} as any })
    return { service, insertManySpy, clients }
  }

  it("emits activity:read with the flipped id and empty streamIds on a per-row read", async () => {
    const { service, insertManySpy, clients } = setupEmit()
    const markSpy = spyOn(ActivityRepository, "markAsRead").mockResolvedValue({
      activityId: "act_1",
      streamId: STREAM_ID,
    })

    await service.markAsRead(USER_ID, WORKSPACE_ID, "act_1")

    expect(markSpy).toHaveBeenCalledWith(clients[0], WORKSPACE_ID, USER_ID, "act_1")
    expect(insertManySpy).toHaveBeenCalledWith(clients[0], [
      {
        eventType: "activity:read",
        payload: {
          workspaceId: WORKSPACE_ID,
          targetUserId: USER_ID,
          activityIds: ["act_1"],
          streamIds: [],
        },
      },
    ])
  })
})

describe("ActivityService.processMemberAdded", () => {
  afterEach(() => {
    mock.restore()
  })
})
