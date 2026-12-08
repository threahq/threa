import { afterAll, describe, test, expect, mock, spyOn, beforeEach } from "bun:test"
import type { PoolClient } from "pg"
import { StreamService } from "./service"
import * as access from "./access"
import * as guestDmPolicy from "./guest-dm-policy"
import { StreamRepository } from "./repository"
import { StreamMemberRepository, type StreamMember } from "./member-repository"
import { ReadStateRepository } from "./read-state-repository"
import { StreamEventRepository } from "./event-repository"
import { SparseReadRepository } from "./sparse-read-repository"
import { OutboxRepository } from "../../lib/outbox"
import * as workspaces from "../workspaces"
import { UserRepository } from "../workspaces"
import { UserPreferencesRepository } from "../user-preferences"
import { MessageRepository } from "../messaging"
import { StreamContextRepository } from "../stream-context"
import { E2eStreamsRepository, E2eStreamActorsRepository, StreamE2eKeyWrapsRepository } from "../e2e-streams"
import { EnclaveRuntimesRepository } from "../enclave-runtimes"
import { RuntimeE2eKeysRepository } from "../bot-runtimes"
import { BotRepository } from "../public-api"
import { BotChannelAccessRepository } from "../api-keys"
import * as idModule from "../../lib/id"
import * as db from "../../db"
import { HttpError } from "../../lib/errors"

const mockFindById = spyOn(StreamRepository, "findById")
spyOn(StreamRepository, "findByIds").mockImplementation(async (client, workspaceId, ids) => {
  const streams = await Promise.all(ids.map((id) => mockFindById(client, workspaceId, id)))
  return streams.filter((stream): stream is NonNullable<typeof stream> => stream != null)
})
spyOn(StreamRepository, "listAncestorChainIds").mockImplementation(async (client, workspaceId, ids) => {
  const chain = new Set<string>()
  const pending = [...ids]
  for (let id = pending.shift(); id; id = pending.shift()) {
    if (chain.has(id)) continue
    chain.add(id)
    const stream = await mockFindById(client, workspaceId, id)
    if (stream?.parentStreamId) pending.push(stream.parentStreamId)
    if (stream?.rootStreamId) pending.push(stream.rootStreamId)
  }
  return [...chain].sort()
})
spyOn(StreamRepository, "findByIdsForUpdateBlocking").mockImplementation(async (client, workspaceId, ids) => {
  const streams = await Promise.all(ids.map((id) => mockFindById(client, workspaceId, id)))
  return streams.filter((stream): stream is NonNullable<typeof stream> => stream != null)
})
spyOn(StreamMemberRepository, "lockMemberships").mockImplementation(
  async (_client, _workspaceId, streamIds) => new Set(streamIds)
)
spyOn(StreamMemberRepository, "lockMemberPairs").mockImplementation(
  async (_client, _workspaceId, pairs) => new Set(pairs.map(({ streamId, memberId }) => `${streamId}:${memberId}`))
)
spyOn(BotChannelAccessRepository, "lockGrants").mockResolvedValue(new Set())
// Stands in for the browse lookup against the fake `{}` client: every user of an open root reads it.
spyOn(access, "usersReadingWithoutMembership").mockImplementation(async (_client, _workspaceId, visibility, userIds) =>
  visibility === "public" || visibility === "guest_public" ? new Set(userIds) : new Set()
)
const mockIsGuestDmOpenForUsers = spyOn(guestDmPolicy, "isGuestDmOpenForUsers")
// Stands in for the policy lookup against the fake `{}` client: no existing DM is closed by the guest DM policy.
spyOn(guestDmPolicy, "findGuestPolicyClosedDmIds").mockResolvedValue(new Set())
// Stands in for the browse lookup against the fake `{}` client: every channel manager here can browse.
spyOn(workspaces, "findUserIdsWithoutBrowse").mockResolvedValue(new Set())
const mockInsertOrFindByUniquenessKey = spyOn(StreamRepository, "insertOrFindByUniquenessKey")
const mockInsertMember = spyOn(StreamMemberRepository, "insert")
const mockInsertManyMembers = spyOn(StreamMemberRepository, "insertMany")
const mockInsertEvent = spyOn(StreamEventRepository, "insert")
const mockInsertOutbox = spyOn(OutboxRepository, "insert")
const mockFindMembersByIds = spyOn(UserRepository, "findByIds")
const mockMarkStreamE2e = spyOn(E2eStreamsRepository, "markStreamE2e")
const mockUpdate = spyOn(StreamRepository, "update")
const mockUpdateDisplayName = spyOn(StreamRepository, "updateDisplayName")
const mockUpdateSealedName = spyOn(E2eStreamsRepository, "updateSealedName")
// Sparse read overlay pruning/listing runs inside the watermark write paths;
// stub against the fake `{}` client so unit tests never touch a real DB.
const mockPruneAtOrBelow = spyOn(SparseReadRepository, "pruneAtOrBelow").mockResolvedValue(undefined)
const mockDeleteAtOrAbove = spyOn(SparseReadRepository, "deleteAtOrAbove").mockResolvedValue(undefined)
const mockDeleteAllForStreams = spyOn(SparseReadRepository, "deleteAllForStreams").mockResolvedValue(undefined)
spyOn(SparseReadRepository, "listOverlayIds").mockResolvedValue([])
// Read-state shadow writes run inside every watermark write path; stub against
// the fake `{}` client so unit tests never touch a real DB.
const mockReadStateAdvance = spyOn(ReadStateRepository, "advance").mockResolvedValue({
  state: null,
  held: false,
})
const mockReadStateSet = spyOn(ReadStateRepository, "set").mockResolvedValue(null)
const mockReadStateBatchAdvance = spyOn(ReadStateRepository, "batchAdvance").mockResolvedValue({
  states: [],
})
spyOn(ReadStateRepository, "setForUsers").mockResolvedValue(undefined)

spyOn(idModule, "eventId").mockReturnValue("evt_1")
spyOn(idModule, "streamId").mockReturnValue("stream_new")
spyOn(db, "withClient").mockImplementation((_pool, fn) => fn({} as PoolClient))
spyOn(db, "withTransaction").mockImplementation((_pool, fn) => fn({} as PoolClient))

// Module-level spies (declared via `const x = spyOn(...)`) stay attached to the
// target methods for the lifetime of this test file. Without this teardown the
// spies leak into the next test file in the worker — since Bun's `spyOn`
// returns the existing spy when a method is already patched, the next file
// inherits the call history and breaks `expect(...).not.toHaveBeenCalled()`.
afterAll(() => mock.restore())

describe("StreamService.setNotificationLevel", () => {
  let service: StreamService
  const mockUpdateMember = spyOn(StreamMemberRepository, "update")

  const membership: StreamMember = {
    streamId: "stream_1",
    memberId: "usr_1",
    notificationLevel: "muted",
    joinedAt: new Date("2026-01-01T00:00:00.000Z"),
  }

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindById.mockReset()
    mockUpdateMember.mockReset()
    mockInsertOutbox.mockReset()
  })

  test("emits stream:notification_level_updated to the acting user on a real change", async () => {
    mockFindById.mockResolvedValue({ id: "stream_1", type: "channel" } as never)
    mockUpdateMember.mockResolvedValue(membership as never)

    const result = await service.setNotificationLevel("ws_1", "stream_1", "usr_1", "muted")

    expect(result).toEqual(membership)
    expect(mockInsertOutbox).toHaveBeenCalledWith(expect.anything(), "stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamId: "stream_1",
      notificationLevel: "muted",
    })
  })
})

describe("StreamService.joinPublicChannel", () => {
  let service: StreamService

  beforeEach(() => {
    mockFindById.mockReset()
    mockInsertMember.mockReset().mockResolvedValue({
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: new Date(),
    } as never)
    mockInsertEvent.mockReset().mockResolvedValue({
      id: "evt_1",
      streamId: "stream_1",
      sequence: 1n,
      eventType: "member_joined",
      payload: {},
      actorId: "member_1",
      actorType: "user",
      createdAt: new Date(),
    } as never)
    mockInsertOutbox.mockReset().mockResolvedValue({
      id: 1n,
      eventType: "stream:member_joined",
      payload: {},
      createdAt: new Date(),
    } as never)
    service = new StreamService({} as never)
  })

  test("should emit member_joined stream event and outbox event", async () => {
    mockFindById.mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      type: "channel",
      visibility: "public",
    } as never)

    await service.joinPublicChannel("stream_1", "ws_1", "member_1")

    expect(mockInsertEvent).toHaveBeenCalledWith(
      {},
      {
        id: "evt_1",
        workspaceId: "ws_1",
        streamId: "stream_1",
        eventType: "member_joined",
        payload: {},
        actorId: "member_1",
        actorType: "user",
      }
    )

    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:member_joined", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      event: expect.objectContaining({
        id: "evt_1",
        streamId: "stream_1",
        eventType: "member_joined",
        actorId: "member_1",
      }),
    })
  })

  test("should throw 403 when channel is private", async () => {
    mockFindById.mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      type: "channel",
      visibility: "private",
    } as never)

    const error = await service.joinPublicChannel("stream_1", "ws_1", "member_1").catch((e) => e)

    expect(error).toBeInstanceOf(HttpError)
    expect((error as HttpError).status).toBe(403)
  })
})

describe("StreamService.resolveWritableMessageStream", () => {
  let service: StreamService

  beforeEach(() => {
    service = new StreamService({} as never)
  })

  test("should throw 403 when stream is archived", async () => {
    spyOn(StreamRepository, "findNearestArchivedAncestor").mockResolvedValue(null)
    spyOn(service, "getStreamById").mockResolvedValue({
      id: "stream_1",
      workspaceId: "ws_1",
      type: "scratchpad",
      visibility: "private",
      archivedAt: new Date(),
    } as never)
    spyOn(service, "participatesViaRoot").mockResolvedValue(true)

    const error = await service
      .resolveWritableMessageStream({
        workspaceId: "ws_1",
        userId: "usr_1",
        target: { streamId: "stream_1" },
      })
      .catch((e) => e)

    expect(error).toBeInstanceOf(HttpError)
    expect((error as HttpError).status).toBe(403)
    expect((error as HttpError).code).toBe("STREAM_READ_ONLY")
    expect((error as HttpError).details).toEqual({ reason: "archived" })
  })

  test("should throw 403 when a thread sits under an archived ancestor", async () => {
    const rows: Record<string, unknown> = {
      stream_thread: {
        id: "stream_thread",
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_parent",
        rootStreamId: "stream_root",
        archivedAt: null,
      },
      stream_root: {
        id: "stream_root",
        workspaceId: "ws_1",
        type: "scratchpad",
        visibility: "private",
        archivedAt: null,
      },
    }
    spyOn(service, "getStreamById").mockImplementation(
      (async (_workspaceId: string, id: string) => rows[id] ?? null) as never
    )
    const sealedBy = spyOn(StreamRepository, "findNearestArchivedAncestor").mockResolvedValue({
      streamId: "stream_parent",
      archivedAt: new Date(),
    })
    const isMemberSpy = spyOn(service, "participatesViaRoot").mockResolvedValue(true)

    const error = await service
      .resolveWritableMessageStream({
        workspaceId: "ws_1",
        userId: "usr_1",
        target: { streamId: "stream_thread" },
      })
      .catch((e) => e)

    expect(error).toBeInstanceOf(HttpError)
    expect((error as HttpError).status).toBe(403)
    expect((error as HttpError).code).toBe("STREAM_READ_ONLY")
    expect((error as HttpError).details).toEqual({ reason: "archived" })
    expect(isMemberSpy).toHaveBeenCalledWith("ws_1", "stream_root", "usr_1")
    expect(sealedBy).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_thread")
  })
})

describe("StreamService.resolveMessageWriteTarget", () => {
  let service: StreamService
  const channel = { id: "stream_1", workspaceId: "ws_1", type: "channel", visibility: "private", archivedAt: null }

  beforeEach(() => {
    service = new StreamService({} as never)
    spyOn(StreamRepository, "findNearestArchivedAncestor").mockResolvedValue(null)
  })

  const resolve = () =>
    service.resolveMessageWriteTarget({ workspaceId: "ws_1", userId: "usr_1", target: { streamId: "stream_1" } })

  test("should resolve a participant's own stream as local and a participant's copy as copy", async () => {
    spyOn(service, "participatesViaRoot").mockResolvedValue(true)
    const getStream = spyOn(service, "getStreamById")

    getStream.mockResolvedValue({ ...channel, originWorkspaceId: null } as never)
    const own = await resolve()
    getStream.mockResolvedValue({ ...channel, originWorkspaceId: "ws_host" } as never)
    const copy = await resolve()

    expect([own.kind, copy.kind]).toEqual(["local", "copy"])
  })

  test("should refuse a copy with the reason that holds when the writer doesn't participate or the copy is archived", async () => {
    const copy = { ...channel, visibility: "public", originWorkspaceId: "ws_host" }
    spyOn(service, "getStreamById").mockResolvedValue(copy as never)
    const isMember = spyOn(service, "participatesViaRoot")
    const reason = async () => ((await resolve().catch((e) => e)) as HttpError).details

    isMember.mockResolvedValue(false)
    const stranger = await reason()
    isMember.mockResolvedValue(true)
    spyOn(service, "getStreamById").mockResolvedValue({ ...copy, archivedAt: new Date() } as never)
    const archived = await reason()

    expect({ stranger, archived }).toEqual({ stranger: { reason: "not_a_member" }, archived: { reason: "archived" } })
  })
})

describe("StreamService.createOrFindScratchpadInTransaction memory mode", () => {
  const mockInsertStream = spyOn(StreamRepository, "insert")

  beforeEach(() => {
    mockInsertStream
      .mockReset()
      .mockImplementation(async (_db, params) => ({ id: params.id, type: "scratchpad", description: null }) as never)
    mockInsertMember.mockReset().mockResolvedValue({} as never)
    mockInsertOutbox.mockReset().mockResolvedValue({ id: 1n } as never)
  })

  test("should start memory off when a scratchpad is created with a companion persona", async () => {
    const service = new StreamService({} as never)

    await service.createOrFindScratchpadInTransaction({} as never, {
      workspaceId: "ws_1",
      createdBy: "usr_1",
      companionMode: "on",
      companionPersonaId: "persona_1",
    })
    await service.createOrFindScratchpadInTransaction({} as never, { workspaceId: "ws_1", createdBy: "usr_1" })

    expect(mockInsertStream.mock.calls.map(([, params]) => params.memoryMode)).toEqual(["off", "auto"])
  })
})

describe("StreamService.findOrCreateDm", () => {
  let service: StreamService

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindMembersByIds.mockReset()
    mockIsGuestDmOpenForUsers.mockReset().mockResolvedValue(true)
    mockInsertOrFindByUniquenessKey.mockReset()
    mockInsertManyMembers.mockReset().mockResolvedValue([] as never)
    mockInsertOutbox.mockReset().mockResolvedValue({
      id: 1n,
      eventType: "stream:created",
      payload: {},
      createdAt: new Date(),
    } as never)
  })

  test("should create or find dm by canonical uniqueness key without pre-read", async () => {
    const stream = {
      id: "stream_dm_1",
      workspaceId: "ws_1",
      type: "dm",
      visibility: "private",
    } as never

    mockFindMembersByIds.mockResolvedValue([
      { id: "usr_1", workspaceId: "ws_1" },
      { id: "usr_2", workspaceId: "ws_1" },
    ] as never)
    mockInsertOrFindByUniquenessKey.mockResolvedValue({ stream, created: true } as never)

    const result = await service.findOrCreateDm({
      workspaceId: "ws_1",
      userOneId: "usr_2",
      userTwoId: "usr_1",
    })

    expect(mockInsertOrFindByUniquenessKey).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        workspaceId: "ws_1",
        type: "dm",
        uniquenessKey: "dm:usr_1:usr_2",
        createdBy: "usr_2",
      })
    )
    expect(mockInsertManyMembers).toHaveBeenCalledWith({}, "ws_1", "stream_dm_1", ["usr_1", "usr_2"])
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      {},
      "stream:created",
      expect.objectContaining({
        workspaceId: "ws_1",
        streamId: "stream_dm_1",
        dmUserIds: ["usr_1", "usr_2"],
      })
    )
    expect(result).toBe(stream)
  })

  test("should refuse a pair the guest DM policy closes before creating the dm", async () => {
    mockFindMembersByIds.mockResolvedValue([
      { id: "usr_1", workspaceId: "ws_1" },
      { id: "usr_2", workspaceId: "ws_1" },
    ] as never)
    mockIsGuestDmOpenForUsers.mockResolvedValue(false)

    const error = await service
      .findOrCreateDm({ workspaceId: "ws_1", userOneId: "usr_1", userTwoId: "usr_2" })
      .catch((e) => e)

    expect({
      error: error instanceof HttpError,
      status: error.status,
      code: error.code,
      details: error.details,
    }).toEqual({
      error: true,
      status: 403,
      code: "STREAM_READ_ONLY",
      details: { reason: "guest_dm_policy" },
    })
    expect(mockInsertOrFindByUniquenessKey).not.toHaveBeenCalled()
  })
})

describe("StreamService.createThread (via create)", () => {
  let service: StreamService

  const parentStream = {
    id: "stream_channel",
    workspaceId: "ws_1",
    type: "channel",
    visibility: "private",
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
  }

  const thread = {
    id: "stream_new",
    workspaceId: "ws_1",
    type: "thread",
    visibility: "private",
    parentStreamId: "stream_channel",
    parentAnchorId: "msg_1",
    rootStreamId: "stream_channel",
    createdBy: "member_creator",
    createdAt: new Date().toISOString(),
  }

  const mockInsertThreadOrFind = spyOn(StreamRepository, "insertThreadOrFind")
  // createThreadOn locks the msg anchor FOR UPDATE (INV-20), so the anchor lookup
  // this describe drives is findByIdForUpdate.
  const mockMessageFindByIdForUpdate = spyOn(MessageRepository, "findByIdForUpdate")
  const mockIsMember = spyOn(StreamMemberRepository, "isMember")
  const mockFindByStreamAndMember = spyOn(StreamMemberRepository, "findByStreamAndMember")
  const mockUpdateMember = spyOn(StreamMemberRepository, "update")
  const mockInsertContext = spyOn(StreamContextRepository, "insertMany")

  beforeEach(() => {
    service = new StreamService({} as never)
    mockInsertContext.mockReset().mockResolvedValue(0)
    mockFindById.mockReset().mockResolvedValue(parentStream as never)
    mockInsertThreadOrFind.mockReset().mockResolvedValue({ stream: thread, created: true } as never)
    mockIsMember.mockReset().mockResolvedValue(false)
    mockInsertMember.mockReset().mockResolvedValue({
      streamId: thread.id,
      memberId: "member_creator",
      notificationLevel: null,
      joinedAt: new Date(),
    } as never)
    mockFindByStreamAndMember.mockReset().mockResolvedValue(null)
    mockInsertEvent.mockReset().mockResolvedValue({
      id: "evt_1",
      streamId: thread.id,
      sequence: 1n,
      eventType: "member_added",
      payload: {},
      actorId: "member_author",
      actorType: "user",
      createdAt: new Date(),
    } as never)
    mockUpdateMember.mockReset().mockResolvedValue(undefined as never)
    mockInsertOutbox.mockReset().mockResolvedValue({ id: 1n } as never)
  })

  test("emits stream:member_added for parent message author so they see the thread in real-time", async () => {
    mockMessageFindByIdForUpdate.mockResolvedValue({
      id: "msg_1",
      streamId: "stream_channel",
      authorType: "user",
      authorId: "member_author",
      contentMarkdown: "anchor",
      createdAt: new Date("2026-05-01T00:00:00.000Z"),
      sequence: 1n,
    } as never)

    await service.create({
      workspaceId: "ws_1",
      type: "thread",
      parentStreamId: "stream_channel",
      parentAnchorId: "msg_1",
      createdBy: "member_creator",
    })

    expect(mockInsertOutbox).toHaveBeenCalledWith(
      {},
      "stream:member_added",
      expect.objectContaining({
        workspaceId: "ws_1",
        streamId: thread.id,
        memberId: "member_author",
      })
    )
  })

  test("seals a thread created under an E2E scratchpad root (INV-E1: inherit key, wraps, actors)", async () => {
    // Root scratchpad is E2E; the thread must inherit its E2E state in the same
    // transaction so replies can't land as server-readable plaintext.
    const e2eRoot = {
      id: "stream_root",
      workspaceId: "ws_1",
      type: "scratchpad",
      visibility: "private",
      rootStreamId: null,
      companionMode: "on",
      companionPersonaId: null,
      e2eEnabled: true,
    }
    const e2eThread = { ...thread, parentStreamId: "stream_root", rootStreamId: "stream_root" }
    const sealedThread = { ...e2eThread, e2eEnabled: true, e2eOwnerKeyId: "uik_owner" }

    mockMessageFindByIdForUpdate.mockResolvedValue({
      id: "msg_1",
      streamId: "stream_root",
      authorType: "user",
      authorId: "member_author",
      contentMarkdown: "anchor",
      createdAt: new Date("2026-05-01T00:00:00.000Z"),
      sequence: 1n,
    } as never)
    // findById: parent/root → e2eRoot; the post-copy re-read of the thread → sealed.
    mockFindById
      .mockReset()
      .mockImplementation(((_c: unknown, _workspaceId: string, id: string) =>
        Promise.resolve(id === e2eThread.id ? sealedThread : e2eRoot)) as never)
    mockInsertThreadOrFind.mockResolvedValue({ stream: { ...e2eThread }, created: true } as never)

    const getByStreamId = spyOn(E2eStreamsRepository, "getByStreamId").mockResolvedValue({
      streamId: "stream_root",
      workspaceId: "ws_1",
      ownerUserId: "usr_owner",
      ownerUserKeyId: "uik_owner",
      currentKeyGeneration: 2,
      enabledAt: new Date(),
    } as never)
    mockMarkStreamE2e.mockReset().mockResolvedValue({} as never)
    const copyActors = spyOn(E2eStreamActorsRepository, "copyToStream").mockResolvedValue(undefined as never)

    const result = await service.create({
      workspaceId: "ws_1",
      type: "thread",
      parentStreamId: "stream_root",
      parentAnchorId: "msg_1",
      createdBy: "member_creator",
    })

    expect(getByStreamId).toHaveBeenCalledWith({}, "ws_1", "stream_root")
    expect(mockMarkStreamE2e).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        streamId: e2eThread.id,
        workspaceId: "ws_1",
        ownerUserId: "usr_owner",
        ownerUserKeyId: "uik_owner",
        currentKeyGeneration: 2,
      })
    )
    // Actors are copied (so the enclave-actor dispatch gate fires for the thread)
    // but key-WRAPS are NOT — the thread shares the root's SSK and resolves it
    // against the root's wraps (a copied wrap is HPKE-bound to the root id and
    // can't be unwrapped under the thread id).
    expect(copyActors).toHaveBeenCalledWith(
      {},
      { workspaceId: "ws_1", fromStreamId: "stream_root", toStreamId: e2eThread.id }
    )
    expect(StreamE2eKeyWrapsRepository).not.toHaveProperty("copyToStream")
    // The returned/broadcast thread reflects the sealed state.
    expect(result).toMatchObject({ id: e2eThread.id, e2eEnabled: true, e2eOwnerKeyId: "uik_owner" })
  })
})

describe("StreamService.createThreadOn anchor routing", () => {
  let service: StreamService

  const parentStream = {
    id: "stream_channel",
    workspaceId: "ws_1",
    type: "channel",
    visibility: "private",
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
  }

  const thread = {
    id: "stream_new",
    workspaceId: "ws_1",
    type: "thread",
    visibility: "private",
    parentStreamId: "stream_channel",
    parentAnchorId: "event_1",
    rootStreamId: "stream_channel",
    createdBy: "member_creator",
    createdAt: new Date().toISOString(),
  }

  const mockInsertThreadOrFind = spyOn(StreamRepository, "insertThreadOrFind")
  // createThreadOn locks the anchor message FOR UPDATE (INV-20) — the msg-anchor
  // race guard — so the routing test spies the locking read, not plain findById.
  const mockMessageFindByIdForUpdate = spyOn(MessageRepository, "findByIdForUpdate")
  const mockEventFindById = spyOn(StreamEventRepository, "findById")
  const mockIsMember = spyOn(StreamMemberRepository, "isMember")

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindById.mockReset().mockResolvedValue(parentStream as never)
    mockInsertThreadOrFind.mockReset().mockResolvedValue({ stream: thread, created: true } as never)
    mockIsMember.mockReset().mockResolvedValue(false)
    mockInsertMember.mockReset().mockResolvedValue({} as never)
    mockInsertEvent.mockReset().mockResolvedValue({ id: "evt_1", actorId: "member_author" } as never)
    mockInsertOutbox.mockReset().mockResolvedValue({ id: 1n } as never)
    mockMessageFindByIdForUpdate.mockReset()
    mockEventFindById.mockReset()
  })

  test("event anchor: threadable event succeeds, passes parentAnchorId, adds event actor as member", async () => {
    mockEventFindById.mockResolvedValue({
      id: "event_1",
      streamId: "stream_channel",
      eventType: "delegation:created",
      actorId: "member_author",
      actorType: "user",
    } as never)

    await service.create({
      workspaceId: "ws_1",
      type: "thread",
      parentStreamId: "stream_channel",
      parentAnchorId: "event_1",
      createdBy: "member_creator",
    })

    expect(mockMessageFindByIdForUpdate).not.toHaveBeenCalled()
    expect(mockEventFindById).toHaveBeenCalledWith(expect.anything(), "ws_1", "event_1")
    expect(mockInsertThreadOrFind).toHaveBeenCalledWith({}, expect.objectContaining({ parentAnchorId: "event_1" }))
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      {},
      "stream:member_added",
      expect.objectContaining({ streamId: thread.id, memberId: "member_author" })
    )
  })

  test("event anchor: a non-threadable event type is rejected", async () => {
    mockEventFindById.mockResolvedValue({
      id: "event_1",
      streamId: "stream_channel",
      eventType: "member_joined",
      actorId: "member_author",
      actorType: "user",
    } as never)

    await expect(
      service.create({
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_channel",
        parentAnchorId: "event_1",
        createdBy: "member_creator",
      })
    ).rejects.toMatchObject({ status: 400, code: "ANCHOR_NOT_THREADABLE" })
    expect(mockInsertThreadOrFind).not.toHaveBeenCalled()
  })

  test("should reject with ANCHOR_NOT_THREADABLE when the event anchor is a message_created event", async () => {
    mockEventFindById.mockResolvedValue({
      id: "event_1",
      streamId: "stream_channel",
      eventType: "message_created",
      actorId: "member_author",
      actorType: "user",
    } as never)

    await expect(
      service.create({
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_channel",
        parentAnchorId: "event_1",
        createdBy: "member_creator",
      })
    ).rejects.toMatchObject({ status: 400, code: "ANCHOR_NOT_THREADABLE" })
    expect(mockInsertThreadOrFind).not.toHaveBeenCalled()
  })

  test("event anchor: an event on another stream is rejected", async () => {
    mockEventFindById.mockResolvedValue({
      id: "event_1",
      streamId: "stream_other",
      eventType: "delegation:created",
      actorId: "member_author",
      actorType: "user",
    } as never)

    await expect(
      service.create({
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_channel",
        parentAnchorId: "event_1",
        createdBy: "member_creator",
      })
    ).rejects.toMatchObject({ status: 404, code: "ANCHOR_NOT_FOUND" })
  })
})

describe("StreamService.inviteActor", () => {
  let service: StreamService

  const mockGetByStreamId = spyOn(E2eStreamsRepository, "getByStreamId")
  const mockAddActor = spyOn(E2eStreamActorsRepository, "add")
  const mockListForStream = spyOn(E2eStreamActorsRepository, "listForStream")
  const mockListLiveEiks = spyOn(EnclaveRuntimesRepository, "listLive")
  const mockFindBot = spyOn(BotRepository, "findById")
  const mockFindLiveBiks = spyOn(RuntimeE2eKeysRepository, "listLiveForBot")

  const updatedStream = {
    id: "stream_e2e",
    workspaceId: "ws_1",
    type: "scratchpad",
    e2eEnabled: true,
    e2eActors: [{ kind: "enclave", actorId: "enclave", keyId: null }],
  } as never

  const ownedE2eStream = {
    streamId: "stream_e2e",
    workspaceId: "ws_1",
    ownerUserId: "usr_owner",
    ownerUserKeyId: "e2ek_owner",
    currentKeyGeneration: 0,
  } as never

  beforeEach(() => {
    service = new StreamService({} as never)
    mockGetByStreamId.mockReset()
    mockAddActor.mockReset().mockResolvedValue(true)
    mockFindById.mockReset().mockResolvedValue(updatedStream)
    mockInsertOutbox.mockReset().mockResolvedValue({ id: 1n } as never)
    // Default: one enclave actor, no live key → keyRoll null. Tests opt in.
    mockListForStream.mockReset().mockResolvedValue([{ kind: "enclave", actorId: "enclave", keyId: null }])
    mockListLiveEiks.mockReset().mockResolvedValue([])
    mockFindBot.mockReset().mockResolvedValue({ id: "bot_pi", archivedAt: null } as never)
    mockFindLiveBiks.mockReset().mockResolvedValue([])
  })

  test("pins the enclave sentinel id, emits stream:updated, and returns null keyRoll when no live key exists", async () => {
    mockGetByStreamId.mockResolvedValue(ownedE2eStream)

    const result = await service.inviteActor("ws_1", "stream_e2e", "usr_owner", "enclave")

    expect(mockAddActor).toHaveBeenCalledWith({}, "ws_1", "stream_e2e", "enclave", "enclave", null)
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:updated", {
      workspaceId: "ws_1",
      streamId: "stream_e2e",
      stream: updatedStream,
    })
    expect(result.stream).toBe(updatedStream)
    expect(result.keyRoll).toBeNull()
  })

  test("returns a keyRoll wrapping the next generation to every live enclave EIK", async () => {
    mockGetByStreamId.mockResolvedValue(ownedE2eStream)
    mockListLiveEiks.mockResolvedValue([
      { keyId: "eik_a", publicKey: new Uint8Array([1, 2, 3]) },
      { keyId: "eik_b", publicKey: new Uint8Array([4, 5, 6]) },
    ] as never)

    const result = await service.inviteActor("ws_1", "stream_e2e", "usr_owner", "enclave")

    expect(result.keyRoll).toEqual({
      nextGeneration: 1,
      recipients: [
        { recipientKeyId: "eik_a", recipientKind: "enclave", publicKey: Buffer.from([1, 2, 3]).toString("base64") },
        { recipientKeyId: "eik_b", recipientKind: "enclave", publicKey: Buffer.from([4, 5, 6]).toString("base64") },
      ],
    })
  })

  test("throws 403 when the caller is not the stream owner", async () => {
    mockGetByStreamId.mockResolvedValue(ownedE2eStream)

    const error = await service.inviteActor("ws_1", "stream_e2e", "usr_intruder", "enclave").catch((e) => e)

    expect(error).toBeInstanceOf(HttpError)
    expect((error as HttpError).status).toBe(403)
    expect((error as HttpError).code).toBe("NOT_STREAM_OWNER")
    expect(mockAddActor).not.toHaveBeenCalled()
    expect(mockInsertOutbox).not.toHaveBeenCalled()
  })

  test("should emit bot:e2e_grant scoped to the E2E root when a bot is invited on a thread", async () => {
    mockGetByStreamId.mockResolvedValue(ownedE2eStream)
    mockFindById.mockResolvedValue({
      id: "stream_thread",
      workspaceId: "ws_1",
      type: "thread",
      rootStreamId: "stream_e2e",
      e2eEnabled: true,
      e2eActors: [],
    } as never)

    await service.inviteActor("ws_1", "stream_thread", "usr_owner", "bot", "bot_pi")

    expect(
      mockInsertOutbox.mock.calls
        .filter(([, eventType]) => eventType === "bot:e2e_grant")
        .map(([, , payload]) => payload)
    ).toEqual([{ workspaceId: "ws_1", botId: "bot_pi", streamId: "stream_e2e" }])
  })
})

describe("StreamService.revokeActor", () => {
  let service: StreamService

  const mockGetByStreamId = spyOn(E2eStreamsRepository, "getByStreamId")
  const mockRemoveActor = spyOn(E2eStreamActorsRepository, "removeFromStreamTree")
  const mockDeleteWraps = spyOn(StreamE2eKeyWrapsRepository, "deleteWrapsExclusiveToBot")
  const mockListForStream = spyOn(E2eStreamActorsRepository, "listForStream")
  const mockListLiveEiks = spyOn(EnclaveRuntimesRepository, "listLive")
  const mockFindLiveBiks = spyOn(RuntimeE2eKeysRepository, "listLiveForBot")

  const updatedStream = { id: "stream_e2e", workspaceId: "ws_1", type: "scratchpad", e2eEnabled: true } as never

  const ownedE2eStream = {
    streamId: "stream_e2e",
    workspaceId: "ws_1",
    ownerUserId: "usr_owner",
    ownerUserKeyId: "e2ek_owner",
    currentKeyGeneration: 3,
  } as never

  beforeEach(() => {
    service = new StreamService({} as never)
    mockGetByStreamId.mockReset().mockResolvedValue(ownedE2eStream)
    mockRemoveActor.mockReset().mockResolvedValue(1)
    mockDeleteWraps.mockReset().mockResolvedValue(0)
    mockFindById.mockReset().mockResolvedValue(updatedStream)
    mockInsertOutbox.mockReset().mockResolvedValue({ id: 1n } as never)
    mockListForStream.mockReset().mockResolvedValue([])
    mockListLiveEiks.mockReset().mockResolvedValue([])
    mockFindLiveBiks.mockReset().mockResolvedValue([])
  })

  test("removes the bot from the whole stream tree, drops its exclusive wraps, and tells its runtimes", async () => {
    await service.revokeActor("ws_1", "stream_e2e", "usr_owner", "bot", "bot_pi")

    expect(mockRemoveActor).toHaveBeenCalledWith(
      {},
      { workspaceId: "ws_1", rootStreamId: "stream_e2e", kind: "bot", actorId: "bot_pi" }
    )
    expect(mockDeleteWraps).toHaveBeenCalledWith({}, { workspaceId: "ws_1", streamId: "stream_e2e", botId: "bot_pi" })
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "bot:e2e_revoke", {
      workspaceId: "ws_1",
      botId: "bot_pi",
      streamId: "stream_e2e",
    })
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:updated", {
      workspaceId: "ws_1",
      streamId: "stream_e2e",
      stream: updatedStream,
    })
  })

  test("throws 403 when the caller is not the stream owner", async () => {
    const error = await service.revokeActor("ws_1", "stream_e2e", "usr_intruder", "enclave").catch((e) => e)

    expect((error as HttpError).status).toBe(403)
    expect((error as HttpError).code).toBe("NOT_STREAM_OWNER")
    expect(mockRemoveActor).not.toHaveBeenCalled()
    expect(mockInsertOutbox).not.toHaveBeenCalled()
  })
})

describe("StreamService.rollStreamKey", () => {
  let service: StreamService

  const mockGetByStreamId = spyOn(E2eStreamsRepository, "getByStreamId")
  const mockInsertManyWraps = spyOn(StreamE2eKeyWrapsRepository, "insertMany")
  const mockBumpGeneration = spyOn(E2eStreamsRepository, "bumpKeyGeneration")

  // A transaction client that answers the advisory-lock query rollStreamKey
  // issues before any repo call.
  const lockClient = { query: mock(async () => ({ rows: [], rowCount: 0 })) } as never

  const ownedStream = {
    streamId: "stream_e2e",
    workspaceId: "ws_1",
    ownerUserId: "usr_owner",
    ownerUserKeyId: "e2ek_owner",
    currentKeyGeneration: 0,
  } as never

  const ownerWrap = { recipientKeyId: "e2ek_owner", recipientKind: "user", wrapEnc: "ZW5j", wrapCt: "Y3Q=" }
  const botWrap = { recipientKeyId: "bik_1", recipientKind: "bot", wrapEnc: "ZW5j", wrapCt: "Y3Q=" }

  beforeEach(() => {
    service = new StreamService({} as never)
    spyOn(db, "withTransaction").mockImplementation((_pool, fn) => fn(lockClient))
    mockGetByStreamId.mockReset().mockResolvedValue(ownedStream)
    mockInsertManyWraps.mockReset().mockResolvedValue(undefined as never)
    mockBumpGeneration.mockReset().mockResolvedValue({
      streamId: "stream_e2e",
      workspaceId: "ws_1",
      ownerUserId: "usr_owner",
      ownerUserKeyId: "e2ek_owner",
      currentKeyGeneration: 1,
    } as never)
  })

  // Restore the shared `withTransaction` stub (plain `{}` client) so the
  // lock-client impl set above doesn't leak into later describes.
  afterAll(() => {
    spyOn(db, "withTransaction").mockImplementation((_pool, fn) => fn({} as PoolClient))
  })

  test("stores the wrap batch and bumps the generation atomically", async () => {
    await service.rollStreamKey("ws_1", "stream_e2e", "usr_owner", {
      keyGeneration: 1,
      wraps: [ownerWrap, botWrap] as never,
    })

    expect(mockInsertManyWraps).toHaveBeenCalledWith(
      lockClient,
      expect.arrayContaining([expect.objectContaining({ keyGeneration: 1, recipientKeyId: "bik_1" })])
    )
    expect(mockBumpGeneration).toHaveBeenCalledWith(lockClient, {
      workspaceId: "ws_1",
      streamId: "stream_e2e",
      toGeneration: 1,
    })
  })

  test("throws 403 when the caller is not the owner", async () => {
    const error = await service
      .rollStreamKey("ws_1", "stream_e2e", "usr_intruder", { keyGeneration: 1, wraps: [ownerWrap] as never })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(403)
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
    expect(mockBumpGeneration).not.toHaveBeenCalled()
  })

  test("throws 409 when the generation is not exactly current + 1", async () => {
    const error = await service
      .rollStreamKey("ws_1", "stream_e2e", "usr_owner", { keyGeneration: 5, wraps: [ownerWrap] as never })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(409)
    expect((error as HttpError).code).toBe("E2E_STALE_GENERATION")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })

  test("throws 400 when the owner's own wrap is missing (no self-lockout)", async () => {
    const error = await service
      .rollStreamKey("ws_1", "stream_e2e", "usr_owner", { keyGeneration: 1, wraps: [botWrap] as never })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(400)
    expect((error as HttpError).code).toBe("E2E_OWNER_WRAP_MISSING")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })

  test("throws 409 when the bump guard loses the race after wraps were staged", async () => {
    mockBumpGeneration.mockResolvedValue(null)

    const error = await service
      .rollStreamKey("ws_1", "stream_e2e", "usr_owner", { keyGeneration: 1, wraps: [ownerWrap] as never })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(409)
    expect((error as HttpError).code).toBe("E2E_STALE_GENERATION")
  })
})

describe("StreamService.reviveActorKeyWraps", () => {
  let service: StreamService

  const mockGetByStreamId = spyOn(E2eStreamsRepository, "getByStreamId")
  const mockInsertManyWraps = spyOn(StreamE2eKeyWrapsRepository, "insertMany")
  const mockEnclaveGenerations = spyOn(StreamE2eKeyWrapsRepository, "listGenerationsForRecipientKind")
  const mockListActors = spyOn(E2eStreamActorsRepository, "listForStream")
  const mockListLiveEiks = spyOn(EnclaveRuntimesRepository, "listLive")
  const mockFindLiveBiks = spyOn(RuntimeE2eKeysRepository, "listLiveForBot")

  // A transaction client that answers the advisory-lock query the revive
  // issues before any repo call (same serialization as rollStreamKey).
  const lockClient = { query: mock(async () => ({ rows: [], rowCount: 0 })) } as never

  const ownedStream = {
    streamId: "stream_e2e",
    workspaceId: "ws_1",
    ownerUserId: "usr_owner",
    ownerUserKeyId: "e2ek_owner",
    currentKeyGeneration: 1,
  } as never

  const enclaveWrap = { recipientKeyId: "eik_fresh", recipientKind: "enclave", wrapEnc: "ZW5j", wrapCt: "Y3Q=" }

  beforeEach(() => {
    service = new StreamService({} as never)
    spyOn(db, "withTransaction").mockImplementation((_pool, fn) => fn(lockClient))
    mockGetByStreamId.mockReset().mockResolvedValue(ownedStream)
    mockInsertManyWraps.mockReset().mockResolvedValue(undefined as never)
    mockEnclaveGenerations.mockReset().mockResolvedValue([])
    mockListActors.mockReset().mockResolvedValue([{ kind: "enclave", actorId: "enclave", keyId: null }])
    mockListLiveEiks.mockReset().mockResolvedValue([{ keyId: "eik_fresh", publicKey: new Uint8Array([1]) }] as never)
    mockFindLiveBiks.mockReset().mockResolvedValue([] as never)
  })

  afterAll(() => {
    spyOn(db, "withTransaction").mockImplementation((_pool, fn) => fn({} as PoolClient))
  })

  test("stores re-wraps for live actor keys at the current generation, with no generation bump", async () => {
    // `spyOn` returns the suite-shared spy (rollStreamKey's tests already called
    // it) — clear so the assertion below sees only this test's calls.
    const mockBumpGeneration = spyOn(E2eStreamsRepository, "bumpKeyGeneration")
    mockBumpGeneration.mockClear()

    await service.reviveActorKeyWraps("ws_1", "stream_e2e", "usr_owner", {
      keyGeneration: 1,
      wraps: [enclaveWrap] as never,
    })

    expect(mockInsertManyWraps).toHaveBeenCalledWith(lockClient, [
      {
        workspaceId: "ws_1",
        streamId: "stream_e2e",
        keyGeneration: 1,
        recipientKeyId: "eik_fresh",
        recipientKind: "enclave",
        wrapEnc: "ZW5j",
        wrapCt: "Y3Q=",
      },
    ])
    expect(mockBumpGeneration).not.toHaveBeenCalled()
  })

  test("throws 403 when the caller is not the owner", async () => {
    const error = await service
      .reviveActorKeyWraps("ws_1", "stream_e2e", "usr_intruder", { keyGeneration: 1, wraps: [enclaveWrap] as never })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(403)
    expect((error as HttpError).code).toBe("NOT_STREAM_OWNER")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })

  test("throws 400 when a wrap targets a key that is not live for an invited actor", async () => {
    const error = await service
      .reviveActorKeyWraps("ws_1", "stream_e2e", "usr_owner", {
        keyGeneration: 1,
        wraps: [{ ...enclaveWrap, recipientKeyId: "eik_dead" }] as never,
      })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(400)
    expect((error as HttpError).code).toBe("E2E_RECIPIENT_NOT_LIVE_ACTOR")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })

  // E2EE-7: an enclave restart that follows a key roll leaves the parked turn
  // (and old history/digests) sealed under generations the fresh EIK has no
  // wrap for — revive must be able to re-address those generations too.
  test("stores an older-generation wrap for the enclave when a prior enclave wrap proves it held that generation", async () => {
    // The (dead) enclave EIK held generation 0; the owner's own gen-1 wrap is
    // not an enclave row, so the scoped read returns only [0].
    mockEnclaveGenerations.mockResolvedValue([0])

    await service.reviveActorKeyWraps("ws_1", "stream_e2e", "usr_owner", {
      keyGeneration: 1,
      wraps: [enclaveWrap, { ...enclaveWrap, keyGeneration: 0 }] as never,
    })

    expect(mockInsertManyWraps).toHaveBeenCalledWith(lockClient, [
      expect.objectContaining({ keyGeneration: 1, recipientKeyId: "eik_fresh" }),
      expect.objectContaining({ keyGeneration: 0, recipientKeyId: "eik_fresh" }),
    ])
  })

  test("throws 400 for an older generation no enclave wrap ever existed at", async () => {
    // No enclave wrap exists at generation 0 (only the owner's user wrap), so
    // the scoped read returns no held generations — the enclave never held it.
    mockEnclaveGenerations.mockResolvedValue([])

    const error = await service
      .reviveActorKeyWraps("ws_1", "stream_e2e", "usr_owner", {
        keyGeneration: 1,
        wraps: [{ ...enclaveWrap, keyGeneration: 0 }] as never,
      })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(400)
    expect((error as HttpError).code).toBe("E2E_GENERATION_NOT_HELD")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })

  test("throws 400 when a wrap's kind doesn't match the live key's server-resolved kind", async () => {
    mockListActors.mockResolvedValue([{ kind: "bot", actorId: "bot_1", keyId: null }] as never)
    mockFindLiveBiks.mockResolvedValue([{ keyId: "bik_live", publicKey: "AA==", streamId: null }] as never)
    mockListLiveEiks.mockResolvedValue([] as never)
    // The enclave genuinely held generation 0 — but that must not help a live
    // bot key that merely relabels itself "enclave".
    mockEnclaveGenerations.mockResolvedValue([0])

    const error = await service
      .reviveActorKeyWraps("ws_1", "stream_e2e", "usr_owner", {
        keyGeneration: 1,
        wraps: [
          { keyGeneration: 0, recipientKeyId: "bik_live", recipientKind: "enclave", wrapEnc: "ZW5j", wrapCt: "Y3Q=" },
        ] as never,
      })
      .catch((e) => e)

    expect((error as HttpError).status).toBe(400)
    expect((error as HttpError).code).toBe("E2E_RECIPIENT_NOT_LIVE_ACTOR")
    expect(mockInsertManyWraps).not.toHaveBeenCalled()
  })
})

// The stream:read / stream:read_all payloads carry absolute read positions
// (sync phase 2c): clients derive unread as latestOrdinal - lastReadOrdinal,
// so these events must say where the read lands in message-ordinal space.
describe("StreamService.markAsRead", () => {
  let service: StreamService
  const mockGetMessageOrdinalForEvent = spyOn(StreamEventRepository, "getMessageOrdinalForEvent")
  const mockFindByStreamAndMember = spyOn(StreamMemberRepository, "findByStreamAndMember")
  const mockFindOverride = spyOn(UserPreferencesRepository, "findOverride")

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindOverride.mockReset()
    mockFindOverride.mockResolvedValue(null)
    mockGetMessageOrdinalForEvent.mockReset()
    mockFindByStreamAndMember.mockReset()
    mockReadStateAdvance.mockClear()
    mockInsertOutbox.mockReset()
    mockInsertOutbox.mockResolvedValue({} as never)
  })

  test("sources the stream:read payload from the post-write frontier when it sits above the sent event", async () => {
    // Stale device: this mark-as-read carries evt_9 (seq 42), but the monotonic
    // store already stands at evt_higher (seq 90) from another session. The
    // advance is rejected, so the payload other sessions receive must carry the
    // post-write frontier, and the overlay prune must absorb at it — not at the
    // stale event.
    mockFindByStreamAndMember.mockResolvedValue({ streamId: "stream_1", memberId: "usr_1" } as never)
    mockGetMessageOrdinalForEvent.mockImplementation(async (_db, _workspaceId, _streamId, eventId) => {
      if (eventId === "evt_9") return { sequence: 42n, messageOrdinal: 7 } as never
      if (eventId === "evt_higher") return { sequence: 90n, messageOrdinal: 12 } as never
      return null as never
    })
    mockReadStateAdvance.mockResolvedValue({
      state: {
        streamId: "stream_1",
        userId: "usr_1",
        lastReadEventId: "evt_higher",
      },
      held: false,
    } as never)

    await service.markAsRead("ws_1", "stream_1", "usr_1", "evt_9")

    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamId: "stream_1",
      lastReadEventId: "evt_higher",
      lastReadSequence: "90",
      lastReadOrdinal: 12,
      readMessageIds: [],
      inboxHeld: false,
    })
    expect(mockPruneAtOrBelow).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", 90n)
  })

  test("advances the frontier and emits stream:read for a non-member — membership fetched read-only, never written", async () => {
    // Access (validated in the handler) gates the read, not membership (INV-62):
    // a non-member thread viewer gets the same watermark semantics. Membership is
    // fetched for participation only and returns null here — never upserted.
    mockGetMessageOrdinalForEvent.mockResolvedValue({ sequence: 42n, messageOrdinal: 7 })
    mockFindByStreamAndMember.mockResolvedValue(null)
    mockReadStateAdvance.mockResolvedValueOnce({
      state: {
        workspaceId: "ws_1",
        streamId: "stream_1",
        userId: "usr_1",
        lastReadEventId: "evt_9",
        lastReadAt: null,
        updatedAt: new Date(),
        inboxHeld: true,
        inboxFloorEventId: null,
      },
      held: true,
    })

    const result = await service.markAsRead("ws_1", "stream_1", "usr_1", "evt_9")

    expect(result).toEqual({
      membership: null,
      readState: { lastReadEventId: "evt_9", lastReadSequence: "42", lastReadAt: null },
      lastReadOrdinal: 7,
      readMessageIds: [],
      inboxHeld: true,
    })
    expect(mockFindByStreamAndMember).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1")
    expect(mockReadStateAdvance).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", "evt_9", {
      holdInInbox: true,
    })
    expect(mockPruneAtOrBelow).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", 42n)
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamId: "stream_1",
      lastReadEventId: "evt_9",
      lastReadSequence: "42",
      lastReadOrdinal: 7,
      readMessageIds: [],
      inboxHeld: true,
    })
  })
})

describe("StreamService.markUnread", () => {
  let service: StreamService
  const mockFindByStreamAndMember = spyOn(StreamMemberRepository, "findByStreamAndMember")
  const mockFindByMessageId = spyOn(StreamEventRepository, "findByMessageId")
  const mockFindPreviousMessageEvent = spyOn(StreamEventRepository, "findPreviousMessageEvent")
  const mockCountMessagesThrough = spyOn(StreamEventRepository, "countMessagesThrough")

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindByStreamAndMember.mockReset()
    mockFindByMessageId.mockReset()
    mockFindPreviousMessageEvent.mockReset()
    mockCountMessagesThrough.mockReset()
    mockReadStateSet.mockClear()
    mockInsertOutbox.mockReset()
    mockInsertOutbox.mockResolvedValue({} as never)
  })

  test("points the read pointer at the message before the target and emits stream:read_set", async () => {
    mockFindByMessageId.mockResolvedValue({ id: "evt_5", sequence: 50n } as never)
    mockFindPreviousMessageEvent.mockResolvedValue({ id: "evt_4", sequence: 40n } as never)
    mockCountMessagesThrough.mockResolvedValue(4)
    mockFindByStreamAndMember.mockResolvedValue({ streamId: "stream_1", memberId: "usr_1" } as never)

    await service.markUnread("ws_1", "stream_1", "usr_1", "msg_5")

    expect(mockCountMessagesThrough).toHaveBeenCalledWith({}, "ws_1", "stream_1", 40n)
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read_set", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamId: "stream_1",
      lastReadEventId: "evt_4",
      lastReadSequence: "40",
      lastReadOrdinal: 4,
      readMessageIds: [],
    })
    expect(mockDeleteAtOrAbove).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", 50n)
    // The regress is the sole watermark write.
    expect(mockReadStateSet).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", "evt_4")
  })

  test("sets the frontier and emits stream:read_set for a non-member — membership fetched read-only, never written", async () => {
    // The same-class 404 is gone: a null membership is a successful unread by an
    // access-only viewer, not a missing message. Membership is fetched for
    // participation only and returns null here — never upserted (INV-62).
    mockFindByMessageId.mockResolvedValue({ id: "evt_5", sequence: 50n } as never)
    mockFindPreviousMessageEvent.mockResolvedValue({ id: "evt_4", sequence: 40n } as never)
    mockCountMessagesThrough.mockResolvedValue(4)
    mockFindByStreamAndMember.mockResolvedValue(null)

    const result = await service.markUnread("ws_1", "stream_1", "usr_1", "msg_5")

    expect(result).toEqual({
      membership: null,
      readState: { lastReadEventId: "evt_4", lastReadSequence: "40", lastReadAt: null },
    })
    expect(mockFindByStreamAndMember).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1")
    expect(mockReadStateSet).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", "evt_4")
    expect(mockDeleteAtOrAbove).toHaveBeenCalledWith({}, "ws_1", "stream_1", "usr_1", 50n)
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read_set", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamId: "stream_1",
      lastReadEventId: "evt_4",
      lastReadSequence: "40",
      lastReadOrdinal: 4,
      readMessageIds: [],
    })
  })
})

describe("StreamService.markAllAsRead", () => {
  let service: StreamService
  const mockMemberList = spyOn(StreamMemberRepository, "list")
  const mockStreamList = spyOn(StreamRepository, "list")
  const mockLatestEventIds = spyOn(StreamEventRepository, "getLatestEventIdByStreamBatch")
  const mockReadStateGetBatch = spyOn(ReadStateRepository, "getBatch")
  const mockCountMessages = spyOn(StreamEventRepository, "countMessagesThroughBatch")
  const mockGetSequences = spyOn(StreamEventRepository, "getSequencesByEventIds")
  const READ_ALL_AT = new Date("2024-01-01T00:00:00Z")

  beforeEach(() => {
    service = new StreamService({} as never)
    mockMemberList.mockReset()
    mockStreamList.mockReset()
    mockLatestEventIds.mockReset()
    mockReadStateGetBatch.mockReset()
    mockCountMessages.mockReset()
    mockGetSequences.mockReset()
    mockGetSequences.mockResolvedValue(new Map())
    mockReadStateBatchAdvance.mockReset()
    mockReadStateBatchAdvance.mockResolvedValue({ states: [] })
    mockInsertOutbox.mockReset()
    mockInsertOutbox.mockResolvedValue({} as never)
  })

  test("emits stream:read_all with per-stream absolute read positions and a frontier snapshot", async () => {
    mockMemberList.mockResolvedValue([
      { streamId: "stream_1", memberId: "usr_1" },
      { streamId: "stream_2", memberId: "usr_1" },
    ] as never)
    mockStreamList.mockResolvedValue([{ id: "stream_1" }, { id: "stream_2" }] as never)
    mockLatestEventIds.mockResolvedValue(
      new Map([
        ["stream_1", "evt_a"],
        ["stream_2", "evt_b"],
      ])
    )
    // Both frontiers sit below their latest event, so both advance.
    mockReadStateGetBatch.mockResolvedValue([
      { streamId: "stream_1", lastReadEventId: null },
      { streamId: "stream_2", lastReadEventId: "evt_old" },
    ] as never)
    // The batch advance returns the post-write standalone rows — the snapshot
    // source (sourced post-write, never from membership).
    mockReadStateBatchAdvance.mockResolvedValue({
      states: [
        { streamId: "stream_1", lastReadEventId: "evt_a", lastReadAt: READ_ALL_AT },
        { streamId: "stream_2", lastReadEventId: "evt_b", lastReadAt: READ_ALL_AT },
      ],
    } as never)
    mockGetSequences.mockResolvedValue(
      new Map([
        ["evt_a", "100"],
        ["evt_b", "50"],
      ])
    )
    // The ordinal is counted through each stored frontier's sequence.
    mockCountMessages.mockResolvedValue(
      new Map([
        ["stream_1", 12],
        ["stream_2", 3],
      ])
    )

    const result = await service.markAllAsRead("ws_1", "usr_1")

    expect(result.updatedStreamIds).toEqual(["stream_1", "stream_2"])
    expect(result.frontiers).toEqual([
      {
        streamId: "stream_1",
        lastReadEventId: "evt_a",
        lastReadSequence: "100",
        lastReadOrdinal: 12,
        lastReadAt: READ_ALL_AT.toISOString(),
      },
      {
        streamId: "stream_2",
        lastReadEventId: "evt_b",
        lastReadSequence: "50",
        lastReadOrdinal: 3,
        lastReadAt: READ_ALL_AT.toISOString(),
      },
    ])
    expect(mockReadStateGetBatch).toHaveBeenCalledWith({}, "ws_1", "usr_1", ["stream_1", "stream_2"])
    expect(mockDeleteAllForStreams).toHaveBeenCalledWith({}, "ws_1", "usr_1", ["stream_1", "stream_2"])
    expect(mockCountMessages).toHaveBeenCalledWith(
      {},
      "ws_1",
      new Map([
        ["stream_1", "100"],
        ["stream_2", "50"],
      ])
    )
    expect([mockLatestEventIds, mockGetSequences].map((spy) => spy.mock.calls[0]![1])).toEqual(["ws_1", "ws_1"])
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read_all", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamIds: ["stream_1", "stream_2"],
      reads: [
        { streamId: "stream_1", lastReadOrdinal: 12 },
        { streamId: "stream_2", lastReadOrdinal: 3 },
      ],
      frontiers: result.frontiers,
    })
    expect(mockReadStateBatchAdvance).toHaveBeenCalledWith(
      {},
      "ws_1",
      "usr_1",
      new Map([
        ["stream_1", "evt_a"],
        ["stream_2", "evt_b"],
      ])
    )
  })

  test("carries the higher standing frontier when the monotonic guard rejects a concurrent advance", async () => {
    // stream_1's attempted advance loses a race: a concurrent read already
    // moved the watermark past evt_a, so the batch upsert's guard rejects it.
    // batchAdvance still returns the authoritative post-write row (evt_higher),
    // and updatedStreamIds/reads/frontiers/outbox all carry IT — every
    // attempted stream gets exactly one frontier.
    mockMemberList.mockResolvedValue([{ streamId: "stream_1", memberId: "usr_1" }] as never)
    mockStreamList.mockResolvedValue([{ id: "stream_1" }] as never)
    mockLatestEventIds.mockResolvedValue(new Map([["stream_1", "evt_a"]]))
    mockReadStateGetBatch.mockResolvedValue([{ streamId: "stream_1", lastReadEventId: null }] as never)
    mockReadStateBatchAdvance.mockResolvedValue({
      states: [{ streamId: "stream_1", lastReadEventId: "evt_higher", lastReadAt: READ_ALL_AT }],
    } as never)
    mockGetSequences.mockResolvedValue(new Map([["evt_higher", "900"]]))
    mockCountMessages.mockResolvedValue(new Map([["stream_1", 12]]))

    const result = await service.markAllAsRead("ws_1", "usr_1")

    expect(result.updatedStreamIds).toEqual(["stream_1"])
    expect(result.frontiers).toEqual([
      {
        streamId: "stream_1",
        lastReadEventId: "evt_higher",
        lastReadSequence: "900",
        lastReadOrdinal: 12,
        lastReadAt: READ_ALL_AT.toISOString(),
      },
    ])
    expect(mockInsertOutbox).toHaveBeenCalledWith({}, "stream:read_all", {
      workspaceId: "ws_1",
      authorId: "usr_1",
      streamIds: ["stream_1"],
      reads: [{ streamId: "stream_1", lastReadOrdinal: 12 }],
      frontiers: result.frontiers,
    })
  })
})

describe("StreamService.updateStream sealed-name handling", () => {
  let service: StreamService

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindById.mockReset()
    mockUpdate.mockReset()
    mockUpdateDisplayName.mockReset()
    mockUpdateSealedName.mockReset()
    mockInsertOutbox.mockReset()
  })

  test("setting a sealed name scrubs the plaintext display_name to null (INV-E1)", async () => {
    const stream = { id: "stream_1", workspaceId: "ws_1", type: "channel", displayName: null } as never
    mockUpdate.mockResolvedValue(stream)
    mockUpdateDisplayName.mockResolvedValue(stream)
    mockUpdateSealedName.mockResolvedValue(true)
    mockFindById.mockResolvedValue(stream)

    // Even if a client sends a plaintext displayName alongside the seal, the
    // server must not persist it — the sealed ciphertext is the only name.
    await service.updateStream(
      "stream_1",
      {
        displayName: "leak",
        sealedName: { ciphertext: "Y3Q=", envelope: { v: 1 } },
      },
      { workspaceId: "ws_1", principal: { kind: "user", userId: "usr_1" } }
    )

    expect(mockUpdateDisplayName).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ streamId: "stream_1", displayName: null, source: "explicit" })
    )
    expect(mockUpdateSealedName).toHaveBeenCalledWith({}, "ws_1", "stream_1", {
      ciphertext: "Y3Q=",
      envelope: { v: 1 },
    })
  })

  test("setting a sealed name on a non-E2E stream fails loudly and emits no outbox event", async () => {
    const stream = { id: "stream_1", workspaceId: "ws_1", type: "channel", displayName: null } as never
    mockUpdate.mockResolvedValue(stream)
    mockUpdateDisplayName.mockResolvedValue(stream)
    mockFindById.mockResolvedValue(stream)
    // No e2e_streams row to update — the stream isn't E2E.
    mockUpdateSealedName.mockResolvedValue(false)

    await expect(
      service.updateStream(
        "stream_1",
        {
          sealedName: { ciphertext: "Y3Q=", envelope: { v: 1 } },
        },
        { workspaceId: "ws_1", principal: { kind: "user", userId: "usr_1" } }
      )
    ).rejects.toMatchObject({ status: 400, code: "STREAM_NOT_E2E" })

    // Transaction rolls back; no stream:updated event for a half-applied rename.
    expect(mockInsertOutbox).not.toHaveBeenCalled()
  })
})

describe("StreamService.updateStream description", () => {
  let service: StreamService

  beforeEach(() => {
    service = new StreamService({} as never)
    mockFindById.mockReset()
    mockUpdate.mockReset()
    mockUpdateDisplayName.mockReset()
    mockInsertOutbox.mockReset()
    mockInsertEvent.mockReset().mockResolvedValue({ id: "evt_1", streamId: "stream_1" } as never)
  })

  test("appends a description_set timeline event + outbox when an actor changes the description", async () => {
    mockUpdate.mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" } as never)
    const authorityStream = { id: "stream_1", workspaceId: "ws_1", type: "channel", visibility: "private" }
    mockFindById
      .mockResolvedValueOnce(authorityStream as never)
      .mockResolvedValueOnce(authorityStream as never)
      .mockResolvedValueOnce({ ...authorityStream, description: "Old" } as never)
      .mockResolvedValueOnce({ ...authorityStream, description: "New" } as never)

    await service.updateStream(
      "stream_1",
      {
        descriptionJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New" }] }] },
        actorId: "usr_1",
      },
      { workspaceId: "ws_1", principal: { kind: "user", userId: "usr_1" } }
    )

    expect(mockInsertEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        eventType: "description_set",
        payload: { descriptionMarkdown: "New" },
        actorId: "usr_1",
        actorType: "user",
      })
    )
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      {},
      "stream:description_set",
      expect.objectContaining({ streamId: "stream_1", event: expect.objectContaining({ id: "evt_1" }) })
    )
  })
})

describe("StreamService.addBotToStream", () => {
  const mockGrantAccess = spyOn(BotChannelAccessRepository, "grantAccess")
  const mockFindBotById = spyOn(BotRepository, "findByIdForUpdate")
  let service: StreamService

  beforeEach(() => {
    mockFindById.mockReset()
    mockFindBotById.mockReset().mockResolvedValue({
      id: "bot_1",
      workspaceId: "ws_1",
      apiKeyId: null,
      type: "personal",
      ownerUserId: "usr_1",
      traits: [],
      slug: "kris-bot",
      name: "Kris's Bot",
      description: null,
      avatarEmoji: null,
      avatarUrl: null,
      archivedAt: null,
      createdAt: new Date("2026-07-13T00:00:00Z"),
      updatedAt: new Date("2026-07-13T00:00:00Z"),
    } as never)
    mockGrantAccess.mockReset().mockResolvedValue(true)
    mockInsertEvent.mockReset().mockResolvedValue({
      id: "evt_1",
      streamId: "stream_dm",
      sequence: 1n,
      eventType: "member_added",
      payload: {},
      actorId: "bot_1",
      actorType: "bot",
      createdAt: new Date(),
    } as never)
    mockInsertOutbox.mockReset().mockResolvedValue({} as never)
    service = new StreamService({} as never)
  })

  test("grants a bot access to a DM stream (contacts stay immutable, bot participants are addable)", async () => {
    mockFindById.mockResolvedValue({ id: "stream_dm", workspaceId: "ws_1", type: "dm" } as never)

    await service.addBotToStream("stream_dm", "bot_1", "ws_1", "usr_1")

    expect(mockGrantAccess).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ workspaceId: "ws_1", botId: "bot_1", streamId: "stream_dm", grantedBy: "usr_1" })
    )
    expect(mockInsertEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ streamId: "stream_dm", eventType: "member_added", actorId: "bot_1", actorType: "bot" })
    )
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      {},
      "stream:member_added",
      expect.objectContaining({
        streamId: "stream_dm",
        memberId: "bot_1",
        // Serialized bot metadata rides the event so members whose roster
        // doesn't hold this personal bot can render the new participant.
        bot: expect.objectContaining({
          id: "bot_1",
          type: "personal",
          ownerUserId: "usr_1",
          name: "Kris's Bot",
          createdAt: "2026-07-13T00:00:00.000Z",
        }),
      })
    )
  })

  test("redirects a thread grant to its root channel", async () => {
    const rows: Record<string, unknown> = {
      stream_thread: {
        id: "stream_thread",
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_root",
        rootStreamId: "stream_root",
      },
      stream_root: { id: "stream_root", workspaceId: "ws_1", type: "channel" },
    }
    mockFindById.mockImplementation(
      (async (_client: unknown, _workspaceId: string, id: string) => rows[id] ?? null) as never
    )

    await service.addBotToStream("stream_thread", "bot_1", "ws_1", "usr_1")

    expect(mockGrantAccess).toHaveBeenCalledWith({}, expect.objectContaining({ streamId: "stream_root" }))
  })
})
