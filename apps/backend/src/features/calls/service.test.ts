import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool, PoolClient } from "pg"
import { CallService } from "./service"
import {
  CallRepository,
  CallInvitationRepository,
  CallParticipantRepository,
  CallEndpointRepository,
  type Call,
  type CallParticipant,
  type CallEndpoint,
} from "./repository"
import * as accessModule from "./access"
import * as streamsModule from "../streams"
import * as workspacesModule from "../workspaces"
import * as activityModule from "../activity"
import * as dbModule from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { CALL_PRODUCT_CAP } from "./config"
import { CloudflareRealtimeError } from "./cloudflare"
import { CallTransportPolicyRepository } from "./policy-repository"

const NOW = new Date("2026-07-19T12:00:00.000Z")

function fakeCall(overrides: Partial<Call> = {}): Call {
  return {
    id: "call_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    startedBy: "usr_a",
    status: "active",
    mode: "video",
    mediaTransport: "sfu",
    chatStreamId: null,
    sharingEndpointId: null,
    rosterVersion: 0,
    transportGeneration: 1,
    graceDeadline: null,
    endedReason: null,
    startedAt: NOW,
    endedAt: null,
    statusChangedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function fakeParticipant(overrides: Partial<CallParticipant> = {}): CallParticipant {
  return {
    id: "callp_1",
    workspaceId: "ws_1",
    callId: "call_1",
    userId: "usr_a",
    status: "joined",
    invitedBy: null,
    removedBy: null,
    joinedAt: NOW,
    leftAt: null,
    statusChangedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function fakeEndpoint(overrides: Partial<CallEndpoint> = {}): CallEndpoint {
  return {
    id: "callep_1",
    workspaceId: "ws_1",
    callId: "call_1",
    participantId: "callp_1",
    epoch: 1,
    connectionSeq: 0,
    status: "connected",
    cfSessionId: null,
    mediaIncarnation: null,
    transportCapability: null,
    publicationRevision: 0,
    mediaState: {},
    publishedTracks: [],
    leaseExpiresAt: NOW,
    createdAt: NOW,
    statusChangedAt: NOW,
    ...overrides,
  }
}

function stubTransaction() {
  // The client carries a no-op `query` so unspied same-tx statements (the roster
  // bumps every membership/connection transition now runs) don't throw; each test
  // that cares spies CallRepository.bumpRosterVersion(Batch) directly and asserts.
  const client = { query: async () => ({ rows: [] }) } as unknown as PoolClient
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn(client))
  // Ring lifecycle now emits outbox events in-tx; stub the insert so unspied
  // emissions don't hit the no-op client (which would map an empty row set).
  spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)
  spyOn(workspacesModule.UserRepository, "findById").mockResolvedValue({ id: "usr_a", name: "Ada" } as never)
  // call_started/call_ended timeline appends (1.4) run in the same tx; stub the
  // event insert + member lookup so unspied appends don't hit the no-op client
  // (StreamEventRepository.insert reads back a sequence row that isn't there).
  spyOn(streamsModule.StreamEventRepository, "insert").mockResolvedValue({ id: "evt_1" } as never)
  spyOn(streamsModule.StreamMemberRepository, "list").mockResolvedValue([])
  spyOn(CallTransportPolicyRepository, "insert").mockImplementation(async (_client, state) => ({
    ...state,
    version: 1,
  }))
}

function makeService() {
  return new CallService({
    pool: {} as Pool,
    featureFlagService: { getWorkspaceFlag: async () => "on" } as never,
    turnIssuer: { issue: async () => ({ iceServers: [], expiresAt: new Date().toISOString() }) },
  })
}

/** Stub the endpoint-admission reads for a clean first join (no live endpoint, epoch 0). */
function stubCleanEndpointAdmission(endpoint = fakeEndpoint()) {
  spyOn(CallEndpointRepository, "findLiveByParticipant").mockResolvedValue(null)
  spyOn(CallEndpointRepository, "maxEpochForParticipant").mockResolvedValue(0)
  const insert = spyOn(CallEndpointRepository, "insert").mockResolvedValue(endpoint)
  return { insert }
}

describe("CallService.startCall — product glare", () => {
  afterEach(() => mock.restore())

  it("the winner creates the call and is admitted with a leased endpoint (created=true)", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(streamsModule, "checkStreamAccess").mockResolvedValue({ id: "stream_1", type: "channel" } as never)
    spyOn(CallRepository, "insertIfNoActiveCall").mockResolvedValue(fakeCall())
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    const admit = spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    const { insert } = stubCleanEndpointAdmission()
    spyOn(CallInvitationRepository, "acceptRingingForUser").mockResolvedValue([])

    const result = await makeService().startCall({
      workspaceId: "ws_1",
      streamId: "stream_1",
      userId: "usr_a",
      mode: "video",
    })

    expect(result).toMatchObject({ created: true, call: { id: "call_1" }, endpoint: { id: "callep_1" } })
    // The freshly-appended `call_started` event is the chat-thread anchor handed
    // back to the client (stubbed StreamEventRepository.insert → { id: "evt_1" }).
    expect(result.chatAnchorId).toBe("evt_1")
    expect(admit).toHaveBeenCalledTimes(1)
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it("start as join past the cap rejects with CALL_FULL", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(streamsModule, "checkStreamAccess").mockResolvedValue({ id: "stream_1", type: "channel" } as never)
    spyOn(CallRepository, "insertIfNoActiveCall").mockResolvedValue(null)
    spyOn(CallRepository, "findOpenByStream").mockResolvedValue(fakeCall())
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(CALL_PRODUCT_CAP)

    await expect(
      makeService().startCall({ workspaceId: "ws_1", streamId: "stream_1", userId: "usr_51", mode: "video" })
    ).rejects.toMatchObject({ code: "CALL_FULL", status: 409 })
  })
})

describe("CallService.startCall — DM ring", () => {
  afterEach(() => mock.restore())

  it("rings the DM peer with a fresh ringing invitation", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({ target: { id: "stream_dm", type: "dm" } } as never)
    spyOn(streamsModule, "checkStreamAccess").mockResolvedValue({ id: "stream_dm", type: "dm" } as never)
    spyOn(CallRepository, "insertIfNoActiveCall").mockResolvedValue(fakeCall({ streamId: "stream_dm" }))
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall({ streamId: "stream_dm" }))
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    stubCleanEndpointAdmission()
    spyOn(CallInvitationRepository, "acceptRingingForUser").mockResolvedValue([])
    spyOn(streamsModule.StreamMemberRepository, "list").mockImplementation((async (_c: unknown, workspaceId: string) =>
      workspaceId === "ws_1" ? [{ memberId: "usr_a" }, { memberId: "usr_peer" }] : []) as never)
    const ring = spyOn(CallInvitationRepository, "insertRinging").mockResolvedValue({
      id: "callinv_1",
      createdAt: NOW,
      expiresAt: NOW,
    } as never)
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().startCall({ workspaceId: "ws_1", streamId: "stream_dm", userId: "usr_a", mode: "audio_only" })

    expect(ring).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ inviteeUserId: "usr_peer", inviterUserId: "usr_a", callId: "call_1" })
    )
    // The ring reaches the invitee (INV-4): user-scoped created event in the same tx.
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "call:invitation_created",
      expect.objectContaining({
        targetUserId: "usr_peer",
        attemptId: "callinv_1",
        callId: "call_1",
        mode: "audio_only",
      })
    )
  })

  it("rejects a start the user cannot access", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockRejectedValue(
      Object.assign(new Error("Stream not found"), { status: 404, code: "STREAM_NOT_FOUND" })
    )

    await expect(
      makeService().startCall({ workspaceId: "ws_1", streamId: "stream_x", userId: "usr_a", mode: "video" })
    ).rejects.toMatchObject({ code: "STREAM_NOT_FOUND", status: 404 })
  })
})

describe("CallService.joinCall — revive, capacity, membership", () => {
  afterEach(() => mock.restore())

  it("rejects a removed participant's self-rejoin", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(accessModule, "checkCallAccess").mockResolvedValue({ call: fakeCall() })
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(1)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(null)

    await expect(
      makeService().joinCall({ workspaceId: "ws_1", callId: "call_1", userId: "usr_removed" })
    ).rejects.toMatchObject({ code: "CALL_PARTICIPANT_REMOVED", status: 403 })
  })

  it("rejects a join with no call access", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(accessModule, "checkCallAccess").mockResolvedValue(null)

    await expect(
      makeService().joinCall({ workspaceId: "ws_1", callId: "call_x", userId: "usr_b" })
    ).rejects.toMatchObject({ code: "CALL_NOT_FOUND", status: 404 })
  })
})

describe("CallService.joinCall — second endpoint / takeover", () => {
  afterEach(() => mock.restore())

  it("rejects a second live endpoint without takeover", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(accessModule, "checkCallAccess").mockResolvedValue({ call: fakeCall() })
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(1)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    spyOn(CallEndpointRepository, "findLiveByParticipant").mockResolvedValue(
      fakeEndpoint({ id: "callep_old", epoch: 3 })
    )

    await expect(
      makeService().joinCall({ workspaceId: "ws_1", callId: "call_1", userId: "usr_a" })
    ).rejects.toMatchObject({ code: "CALL_ENDPOINT_ACTIVE", status: 409 })
  })

  it("takeover closes the old endpoint and mints epoch max+1", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(accessModule, "checkCallAccess").mockResolvedValue({ call: fakeCall() })
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(1)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    spyOn(CallEndpointRepository, "findLiveByParticipant").mockResolvedValue(
      fakeEndpoint({ id: "callep_old", epoch: 3 })
    )
    const close = spyOn(CallEndpointRepository, "close").mockResolvedValue(
      fakeEndpoint({ id: "callep_old", status: "closed" })
    )
    spyOn(CallEndpointRepository, "maxEpochForParticipant").mockResolvedValue(3)
    const insert = spyOn(CallEndpointRepository, "insert").mockResolvedValue(
      fakeEndpoint({ id: "callep_new", epoch: 4 })
    )
    spyOn(CallInvitationRepository, "acceptRingingForUser").mockResolvedValue([])

    const result = await makeService().joinCall({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_a",
      takeover: true,
    })

    expect(close).toHaveBeenCalledWith(expect.anything(), "ws_1", "callep_old")
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ epoch: 4 }))
    expect(result.endpoint.id).toBe("callep_new")
  })
})

describe("CallService.leaveCall", () => {
  afterEach(() => mock.restore())

  it("ends an emptied call IN-TX on an explicit last-leave (skips grace) and appends stream:call_ended", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallEndpointRepository, "findById").mockResolvedValue(fakeEndpoint())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant())
    const close = spyOn(CallEndpointRepository, "close").mockResolvedValue(fakeEndpoint({ status: "closed" }))
    const markLeft = spyOn(CallParticipantRepository, "markLeftIfNoLiveEndpoint").mockResolvedValue(
      fakeParticipant({ status: "left" })
    )
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    const grace = spyOn(CallRepository, "enterGraceIfEmpty").mockResolvedValue(null)
    const end = spyOn(CallRepository, "endActiveIfEmpty").mockResolvedValue(
      fakeCall({ status: "ended", endedReason: "completed", endedAt: NOW })
    )
    // appendCallEndedForLeave's ctx reads (stream visibility + ever-participant set).
    spyOn(streamsModule.StreamRepository, "findById").mockResolvedValue({ visibility: "public" } as never)
    spyOn(CallParticipantRepository, "listUserIdsByCall").mockResolvedValue(new Map([["call_1", ["usr_a"]]]))
    const memberList = spyOn(streamsModule.StreamMemberRepository, "list").mockResolvedValue([
      { memberId: "usr_a" } as never,
    ])
    spyOn(CallInvitationRepository, "cancelRingingForCall").mockResolvedValue([])
    const bump = spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(1)
    spyOn(CallRepository, "findById").mockResolvedValue(fakeCall({ status: "ended", endedReason: "completed" }))
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    const result = await makeService().leaveCall({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_a",
      endpointId: "callep_1",
    })

    expect(close).toHaveBeenCalledWith(expect.anything(), "ws_1", "callep_1")
    expect(markLeft).toHaveBeenCalledTimes(1)
    // The explicit last-leave ends the call directly — grace is only for the reaper path.
    expect(end).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: "completed" }))
    expect(grace).not.toHaveBeenCalled()
    // The end summary rides the outbox in the same tx (INV-4/7) so peers see the ended card.
    expect(memberList).toHaveBeenCalledWith(expect.anything(), "ws_1", { streamId: "stream_1" })
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "stream:call_ended",
      expect.objectContaining({ callId: "call_1", streamId: "stream_1", memberUserIds: ["usr_a"] })
    )
    // A leave bumps the roster version in the same tx (INV-66) so the departed tile isn't a ghost.
    expect(bump).toHaveBeenCalledWith(expect.anything(), "ws_1", "call_1")
    expect(result.call.status).toBe("ended")
  })

  it("a lost end CAS (concurrent join / double last-leave) appends no call_ended and does not throw", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallEndpointRepository, "findById").mockResolvedValue(fakeEndpoint())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant())
    spyOn(CallEndpointRepository, "close").mockResolvedValue(fakeEndpoint({ status: "closed" }))
    spyOn(CallParticipantRepository, "markLeftIfNoLiveEndpoint").mockResolvedValue(fakeParticipant({ status: "left" }))
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    // The CAS loses the row (a concurrent join revived it, or a sibling leave ended it first).
    const end = spyOn(CallRepository, "endActiveIfEmpty").mockResolvedValue(null)
    const streamRead = spyOn(streamsModule.StreamRepository, "findById").mockResolvedValue({
      visibility: "public",
    } as never)
    spyOn(CallInvitationRepository, "cancelRingingForCall").mockResolvedValue([])
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(1)
    spyOn(CallRepository, "findById").mockResolvedValue(fakeCall())
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().leaveCall({ workspaceId: "ws_1", callId: "call_1", userId: "usr_a", endpointId: "callep_1" })

    expect(end).toHaveBeenCalledTimes(1)
    // No ended row → no summary read, no call_ended emit (the winner already emitted it).
    expect(streamRead).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalledWith(expect.anything(), "stream:call_ended", expect.anything())
  })

  it("rejects closing an endpoint owned by another participant", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallEndpointRepository, "findById").mockResolvedValue(fakeEndpoint({ participantId: "callp_other" }))
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant({ id: "callp_1" }))
    const close = spyOn(CallEndpointRepository, "close").mockResolvedValue(fakeEndpoint({ status: "closed" }))

    await expect(
      makeService().leaveCall({ workspaceId: "ws_1", callId: "call_1", userId: "usr_a", endpointId: "callep_other" })
    ).rejects.toMatchObject({ code: "CALL_NOT_PARTICIPANT", status: 403 })
    expect(close).not.toHaveBeenCalled()
  })

  it("cancels the outstanding ring when the inviter hangs up before an answer (no missed call)", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallEndpointRepository, "findById").mockResolvedValue(fakeEndpoint())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant())
    spyOn(CallEndpointRepository, "close").mockResolvedValue(fakeEndpoint({ status: "closed" }))
    spyOn(CallParticipantRepository, "markLeftIfNoLiveEndpoint").mockResolvedValue(fakeParticipant({ status: "left" }))
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    spyOn(CallRepository, "endActiveIfEmpty").mockResolvedValue(fakeCall({ status: "ended", endedReason: "completed" }))
    spyOn(streamsModule.StreamRepository, "findById").mockResolvedValue({ visibility: "public" } as never)
    spyOn(CallParticipantRepository, "listUserIdsByCall").mockResolvedValue(new Map([["call_1", ["usr_a"]]]))
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(1)
    spyOn(CallRepository, "findById").mockResolvedValue(fakeCall({ status: "ended", endedReason: "completed" }))
    const cancelAll = spyOn(CallInvitationRepository, "cancelRingingForCall").mockResolvedValue([
      {
        id: "callinv_1",
        createdAt: NOW,
        workspaceId: "ws_1",
        callId: "call_1",
        inviteeUserId: "usr_peer",
        inviterUserId: "usr_a",
      },
    ] as never)
    const activityInsert = spyOn(activityModule.ActivityRepository, "insert").mockResolvedValue({} as never)
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().leaveCall({ workspaceId: "ws_1", callId: "call_1", userId: "usr_a", endpointId: "callep_1" })

    expect(cancelAll).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ callId: "call_1" }))
    // The retracted ring settles as cancelled to the invitee in the same tx (INV-7).
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "call:invitation_settled",
      expect.objectContaining({ targetUserId: "usr_peer", attemptId: "callinv_1", outcome: "cancelled" })
    )
    // A cancelled ring never lapses to expired → no missed-call activity is created.
    expect(activityInsert).not.toHaveBeenCalled()
  })
})

describe("CallService.removeParticipant", () => {
  afterEach(() => mock.restore())

  it("removes a target and closes their endpoints when the remover is joined", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant({ userId: "usr_remover" }))
    const remove = spyOn(CallParticipantRepository, "remove").mockResolvedValue(
      fakeParticipant({ id: "callp_target", userId: "usr_target", status: "removed", removedBy: "usr_remover" })
    )
    const closeEp = spyOn(CallEndpointRepository, "closeByParticipant").mockResolvedValue([])
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(1)
    const bump = spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(1)

    const result = await makeService().removeParticipant({
      workspaceId: "ws_1",
      callId: "call_1",
      byUserId: "usr_remover",
      targetUserId: "usr_target",
    })

    expect(remove).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ targetUserId: "usr_target", removedBy: "usr_remover" })
    )
    expect(closeEp).toHaveBeenCalledWith(expect.anything(), "ws_1", "callp_target")
    // Removal bumps the roster version in the same tx (INV-66).
    expect(bump).toHaveBeenCalledWith(expect.anything(), "ws_1", "call_1")
    expect(result.status).toBe("removed")
  })

  it("rejects a remover who is not a joined participant", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant({ status: "left" }))

    await expect(
      makeService().removeParticipant({
        workspaceId: "ws_1",
        callId: "call_1",
        byUserId: "usr_x",
        targetUserId: "usr_target",
      })
    ).rejects.toMatchObject({ code: "CALL_NOT_PARTICIPANT", status: 403 })
  })
})

describe("CallService sweeps", () => {
  afterEach(() => mock.restore())

  it("reapLapsedEndpoints locks calls before closing endpoints, then cascades, returning counts", async () => {
    stubTransaction()
    const order: string[] = []
    const lapsed = [
      { workspaceId: "ws_1", callId: "call_1" },
      { workspaceId: "ws_2", callId: "call_1" },
    ]
    spyOn(CallEndpointRepository, "findLapsedCallIds").mockResolvedValue(lapsed)
    spyOn(CallEndpointRepository, "findLapsedWorkspaceIds").mockResolvedValue(["ws_1", "ws_2"])
    const lock = spyOn(CallRepository, "lockForUpdateInOrder").mockImplementation(async () => {
      order.push("lock")
    })
    const reap = spyOn(CallEndpointRepository, "reapLapsed").mockImplementation(async () => {
      order.push("reap")
      return [
        fakeEndpoint({ id: "callep_a", participantId: "callp_a", callId: "call_1", status: "closed" }),
        fakeEndpoint({ id: "callep_b", participantId: "callp_b", callId: "call_1", status: "closed" }),
        fakeEndpoint({
          id: "callep_c",
          workspaceId: "ws_2",
          participantId: "callp_a",
          callId: "call_1",
          status: "closed",
        }),
      ]
    })
    const markLeft = spyOn(CallParticipantRepository, "markLeftWhereNoLiveEndpoint").mockResolvedValue([
      fakeParticipant({ id: "callp_a", status: "left" }),
    ])
    const grace = spyOn(CallRepository, "enterGraceIfEmptyBatch").mockResolvedValue([
      fakeCall({ id: "call_1", status: "empty_grace" }),
      fakeCall({ id: "call_1", workspaceId: "ws_2", status: "empty_grace" }),
    ])
    const cancelRings = spyOn(CallInvitationRepository, "cancelRingingForCalls").mockResolvedValue([])
    // Disconnect-driven emptiness must NOT take the explicit-leave immediate-end path.
    const end = spyOn(CallRepository, "endActiveIfEmpty").mockResolvedValue(null)
    const bumpBatch = spyOn(CallRepository, "bumpRosterVersionBatch").mockResolvedValue(undefined)
    const findCall = spyOn(CallRepository, "findById").mockResolvedValue(null)

    const result = await makeService().reapLapsedEndpoints(NOW)

    expect(result).toEqual({ endpoints: 3, participants: 1, calls: 2 })
    // Call lock precedes the endpoint close — the fix for the endpoint→call AB-BA deadlock.
    expect(order).toEqual(["lock", "reap"])
    expect(lock.mock.calls.map((c) => c.slice(1))).toEqual([[lapsed]])
    expect(reap.mock.calls.map((c) => c.slice(1))).toEqual([[NOW, lapsed]])
    expect(markLeft.mock.calls.map((c) => c.slice(1))).toEqual([
      [
        [
          { workspaceId: "ws_1", participantId: "callp_a" },
          { workspaceId: "ws_1", participantId: "callp_b" },
          { workspaceId: "ws_2", participantId: "callp_a" },
        ],
      ],
    ])
    expect(grace.mock.calls.map((c) => c.slice(1))).toEqual([[{ refs: lapsed, graceDeadline: expect.any(Date) }]])
    expect(cancelRings.mock.calls.map((c) => c.slice(1))).toEqual([[lapsed]])
    // The reaper keeps the grace window (its reconnect buffer) — never ends in-tx.
    expect(end).not.toHaveBeenCalled()
    // The reap cascade bumps the roster version of every touched call in the same tx (INV-66).
    expect(bumpBatch.mock.calls.map((c) => c.slice(1))).toEqual([[lapsed]])
    expect(findCall.mock.calls.map((c) => c.slice(1))).toEqual([
      ["ws_1", "call_1"],
      ["ws_2", "call_1"],
    ])
  })

  it("expireStaleRings settles each ring and lands a missed-call activity for the invitee", async () => {
    stubTransaction()
    spyOn(CallInvitationRepository, "expireStaleRings").mockResolvedValue([
      {
        id: "callinv_1",
        createdAt: NOW,
        workspaceId: "ws_1",
        callId: "call_1",
        inviteeUserId: "usr_peer",
        inviterUserId: "usr_a",
      },
    ] as never)
    spyOn(CallRepository, "findById").mockResolvedValue(fakeCall({ streamId: "stream_dm", mode: "audio_only" }))
    const activityInsert = spyOn(activityModule.ActivityRepository, "insert").mockResolvedValue({
      id: "act_1",
      workspaceId: "ws_1",
      userId: "usr_peer",
      activityType: "missed_call",
      streamId: "stream_dm",
      messageId: null,
      actorId: "usr_a",
      actorType: "user",
      context: {},
      createdAt: NOW,
      isSelf: false,
      emoji: null,
    } as never)
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().expireStaleRings(NOW)

    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "call:invitation_settled",
      expect.objectContaining({ targetUserId: "usr_peer", attemptId: "callinv_1", outcome: "expired" })
    )
    expect(activityInsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ activityType: "missed_call", userId: "usr_peer", streamId: "stream_dm" })
    )
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "activity:created",
      expect.objectContaining({ targetUserId: "usr_peer" })
    )
  })
})

describe("CallService — call_started / call_ended timeline (1.4)", () => {
  afterEach(() => mock.restore())

  it("appends a call_started row + stream:call_started outbox + participants_changed when a call is created", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel", visibility: "public" },
    } as never)
    spyOn(streamsModule, "checkStreamAccess").mockResolvedValue({
      id: "stream_1",
      type: "channel",
      visibility: "public",
    } as never)
    spyOn(CallRepository, "insertIfNoActiveCall").mockResolvedValue(fakeCall())
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    stubCleanEndpointAdmission()
    spyOn(CallInvitationRepository, "acceptRingingForUser").mockResolvedValue([])
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(1)
    spyOn(CallParticipantRepository, "listRoster").mockResolvedValue([
      { userId: "usr_a", endpointId: "callep_1" },
    ] as never)
    const eventInsert = spyOn(streamsModule.StreamEventRepository, "insert").mockResolvedValue({
      id: "evt_started",
    } as never)
    const memberList = spyOn(streamsModule.StreamMemberRepository, "list").mockResolvedValue([
      { memberId: "usr_a" } as never,
    ])
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().startCall({ workspaceId: "ws_1", streamId: "stream_1", userId: "usr_a", mode: "video" })

    expect(eventInsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: "call_started",
        payload: expect.objectContaining({ callId: "call_1", mode: "video", startedBy: "usr_a" }),
      })
    )
    expect(memberList).toHaveBeenCalledWith(expect.anything(), "ws_1", { streamId: "stream_1" })
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "stream:call_started",
      expect.objectContaining({
        callId: "call_1",
        streamId: "stream_1",
        streamVisibility: "public",
        memberUserIds: ["usr_a"],
      })
    )
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "call:participants_changed",
      expect.objectContaining({ callId: "call_1", participantCount: 1, participantUserIds: ["usr_a"] })
    )
  })

  it("appends call_ended carrying the end summary for both the completed and reaped paths", async () => {
    stubTransaction()
    const endedAt = new Date(NOW.getTime() + 5000)
    const cancelRings = spyOn(CallInvitationRepository, "cancelRingingForCalls").mockResolvedValue([])
    spyOn(CallRepository, "endGraceExpired").mockResolvedValue([
      fakeCall({ id: "call_done", status: "ended", endedReason: "completed", startedAt: NOW, endedAt }),
      fakeCall({ id: "call_reaped", status: "ended", endedReason: "reaped", startedAt: NOW, endedAt }),
    ])
    spyOn(streamsModule.StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_1", visibility: "private" },
    ] as never)
    const listUserIds = spyOn(CallParticipantRepository, "listUserIdsByCall").mockImplementation(
      async (_c: unknown, _ws: unknown, ids: readonly string[]) => new Map(ids.map((id) => [id, ["usr_a", "usr_b"]]))
    )
    const eventInsert = spyOn(streamsModule.StreamEventRepository, "insert").mockResolvedValue({
      id: "evt_ended",
    } as never)

    const result = await makeService().endGraceExpiredCalls(NOW)

    expect(result).toEqual({ ended: 2 })
    expect(cancelRings.mock.calls.map((c) => c.slice(1))).toEqual([
      [
        [
          { workspaceId: "ws_1", callId: "call_done" },
          { workspaceId: "ws_1", callId: "call_reaped" },
        ],
      ],
    ])
    expect(eventInsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: "call_ended",
        payload: {
          callId: "call_done",
          durationMs: 5000,
          participantUserIds: ["usr_a", "usr_b"],
          endedReason: "completed",
        },
      })
    )
    expect(eventInsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: "call_ended",
        payload: expect.objectContaining({ callId: "call_reaped", endedReason: "reaped" }),
      })
    )
    // The participant read is batched over every ended call in one pass (INV-56),
    // not one single-element read per call.
    expect(listUserIds).toHaveBeenCalledTimes(1)
    expect(listUserIds).toHaveBeenCalledWith(expect.anything(), "ws_1", ["call_done", "call_reaped"])
  })

  it("should read stream members per workspace when the grace sweep ends calls that share a stream id across workspaces", async () => {
    stubTransaction()
    const endedAt = new Date(NOW.getTime() + 5000)
    const cancelRings = spyOn(CallInvitationRepository, "cancelRingingForCalls").mockResolvedValue([])
    spyOn(CallRepository, "endGraceExpired").mockResolvedValue([
      fakeCall({ id: "call_a", workspaceId: "ws_1", status: "ended", endedReason: "completed", endedAt }),
      fakeCall({ id: "call_b", workspaceId: "ws_2", status: "ended", endedReason: "completed", endedAt }),
    ])
    spyOn(streamsModule.StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_1", visibility: "private" },
    ] as never)
    spyOn(CallParticipantRepository, "listUserIdsByCall").mockImplementation(
      async (_c: unknown, _ws: unknown, ids: readonly string[]) => new Map(ids.map((id) => [id, []]))
    )
    spyOn(streamsModule.StreamEventRepository, "insert").mockResolvedValue({ id: "evt_ended" } as never)
    const memberList = spyOn(streamsModule.StreamMemberRepository, "list").mockImplementation((async (
      _c: unknown,
      workspaceId: string
    ) => [{ streamId: "stream_1", memberId: workspaceId === "ws_1" ? "usr_a" : "usr_b" }]) as never)
    const emit = spyOn(OutboxRepository, "insert").mockResolvedValue({} as never)

    await makeService().endGraceExpiredCalls(NOW)

    expect(cancelRings.mock.calls.map((c) => c.slice(1))).toEqual([
      [
        [
          { workspaceId: "ws_1", callId: "call_a" },
          { workspaceId: "ws_2", callId: "call_b" },
        ],
      ],
    ])
    expect(memberList).toHaveBeenCalledWith(expect.anything(), "ws_1", { streamIds: ["stream_1"] })
    expect(memberList).toHaveBeenCalledWith(expect.anything(), "ws_2", { streamIds: ["stream_1"] })
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "stream:call_ended",
      expect.objectContaining({ workspaceId: "ws_1", callId: "call_a", memberUserIds: ["usr_a"] })
    )
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      "stream:call_ended",
      expect.objectContaining({ workspaceId: "ws_2", callId: "call_b", memberUserIds: ["usr_b"] })
    )
  })
})

function fakeCloudflare(overrides: Record<string, unknown> = {}) {
  return {
    createSession: mock(async () => ({ sessionId: "sess_new", sessionDescription: { type: "answer", sdp: "a" } })),
    renegotiateSession: mock(async () => ({})),
    addLocalTracks: mock(async () => ({ requiresImmediateRenegotiation: true, tracks: [] })),
    pullRemoteTracks: mock(async () => ({ requiresImmediateRenegotiation: false, tracks: [] })),
    closeTracks: mock(async () => ({ tracks: [] })),
    closeSession: mock(async () => {}),
    ...overrides,
  }
}

function makeServiceWithCf(cloudflare: Record<string, unknown>) {
  return new CallService({
    pool: {} as Pool,
    featureFlagService: { getWorkspaceFlag: async () => "on" } as never,
    cloudflare: cloudflare as never,
  })
}

function stubWithClient() {
  spyOn(dbModule, "withClient").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
}

/** Stub the fence reads (call, endpoint, participant) for a live, owned, incarnation-matched endpoint. */
function stubFence(endpoint: CallEndpoint, call = fakeCall()) {
  spyOn(CallRepository, "findById").mockResolvedValue(call)
  spyOn(CallEndpointRepository, "findById").mockResolvedValue(endpoint)
  spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant({ id: endpoint.participantId }))
}

describe("CallService.createEndpointCfSession", () => {
  afterEach(() => mock.restore())

  it("closes the just-created CF session and 409s when the CAS loses to a stale incarnation", async () => {
    stubWithClient()
    spyOn(CallRepository, "findById").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "findByUser").mockResolvedValue(fakeParticipant({ id: "callp_1" }))
    // First findById is the fence read (live, matching incarnation); the second
    // is the post-CAS re-read, by which point a different incarnation owns the row.
    spyOn(CallEndpointRepository, "findById")
      .mockResolvedValueOnce(
        fakeEndpoint({ id: "callep_1", participantId: "callp_1", cfSessionId: null, mediaIncarnation: "inc_1" })
      )
      .mockResolvedValueOnce(
        fakeEndpoint({ id: "callep_1", participantId: "callp_1", cfSessionId: "sess_other", mediaIncarnation: "inc_2" })
      )
    spyOn(CallEndpointRepository, "setCfSessionIfUnset").mockResolvedValue(null)
    const cf = fakeCloudflare()

    const promise = makeServiceWithCf(cf).createEndpointCfSession({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
    })

    await expect(promise).rejects.toMatchObject({ status: 409, code: "CALL_STALE_INCARNATION" })
    expect(cf.closeSession).toHaveBeenCalledWith("sess_new")
  })
})

describe("CallService.setEndpointMediaState", () => {
  afterEach(() => mock.restore())

  it("409s when the media-state write matches nothing — stale incarnation or closed endpoint (S5)", async () => {
    stubTransaction()
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    stubFence(fakeEndpoint({ id: "callep_1", mediaIncarnation: "inc_1" }))
    spyOn(CallEndpointRepository, "setMediaState").mockResolvedValue(null)
    const bump = spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(2)

    const promise = makeService().setEndpointMediaState({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
      mediaState: { muted: true },
    })

    await expect(promise).rejects.toMatchObject({ status: 409, code: "CALL_ENDPOINT_NOT_LIVE" })
    // No roster bump for state that wasn't persisted.
    expect(bump).not.toHaveBeenCalled()
  })
})

describe("CallService.publishTracks", () => {
  afterEach(() => mock.restore())

  it("publishes to CF, sets the registry, and bumps the roster version", async () => {
    stubWithClient()
    stubTransaction()
    stubFence(fakeEndpoint({ id: "callep_1", cfSessionId: "sess_1", mediaIncarnation: "inc_1" }))
    const setTracks = spyOn(CallEndpointRepository, "setPublishedTracks").mockResolvedValue(fakeEndpoint())
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(4)
    spyOn(CallParticipantRepository, "listRoster").mockResolvedValue([])
    const cf = fakeCloudflare()

    const result = await makeServiceWithCf(cf).publishTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
      sdp: { type: "offer", sdp: "o" },
      tracks: [{ kind: "mic", mid: "0", trackName: "mic0" }],
    })

    expect(cf.addLocalTracks).toHaveBeenCalledWith("sess_1", {
      sdp: { type: "offer", sdp: "o" },
      tracks: [{ location: "local", trackName: "mic0", mid: "0" }],
    })
    expect(setTracks).toHaveBeenCalledWith(
      expect.anything(),
      // The registry write is fenced on the caller's incarnation (S5).
      expect.objectContaining({ publishedTracks: [{ kind: "mic", trackName: "mic0" }], mediaIncarnation: "inc_1" })
    )
    expect(result.snapshot.rosterVersion).toBe(4)
  })

  it("should keep the mic track in the registry when a camera publish follows a mic publish", async () => {
    stubWithClient()
    stubTransaction()
    stubFence(
      fakeEndpoint({
        id: "callep_1",
        cfSessionId: "sess_1",
        mediaIncarnation: "inc_1",
        publishedTracks: [{ kind: "mic", trackName: "mic0" }],
      })
    )
    const setTracks = spyOn(CallEndpointRepository, "setPublishedTracks").mockResolvedValue(fakeEndpoint())
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(5)
    spyOn(CallParticipantRepository, "listRoster").mockResolvedValue([])

    await makeServiceWithCf(fakeCloudflare()).publishTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
      sdp: { type: "offer", sdp: "o" },
      tracks: [{ kind: "camera", mid: "1", trackName: "cam0" }],
    })

    expect(setTracks.mock.calls.map(([, params]) => params.publishedTracks)).toEqual([
      [
        { kind: "mic", trackName: "mic0" },
        { kind: "camera", trackName: "cam0" },
      ],
    ])
  })

  it("should reject a camera track with 409 CALL_CAMERA_NOT_ALLOWED when publishing on an audio_only call", async () => {
    stubWithClient()
    stubTransaction()
    stubFence(
      fakeEndpoint({ id: "callep_1", cfSessionId: "sess_1", mediaIncarnation: "inc_1" }),
      fakeCall({ mode: "audio_only" })
    )
    const setTracks = spyOn(CallEndpointRepository, "setPublishedTracks").mockResolvedValue(fakeEndpoint())
    const cf = fakeCloudflare()

    const outcome = await makeServiceWithCf(cf)
      .publishTracks({
        workspaceId: "ws_1",
        callId: "call_1",
        userId: "usr_1",
        endpointId: "callep_1",
        mediaIncarnation: "inc_1",
        sdp: { type: "offer", sdp: "o" },
        tracks: [{ kind: "camera", mid: "1", trackName: "cam0" }],
      })
      .then(
        () => null,
        (err: { status: number; code: string }) => ({ status: err.status, code: err.code })
      )

    expect({
      outcome,
      cfCalls: cf.addLocalTracks.mock.calls.length,
      registryWrites: setTracks.mock.calls.length,
    }).toEqual({ outcome: { status: 409, code: "CALL_CAMERA_NOT_ALLOWED" }, cfCalls: 0, registryWrites: 0 })
  })

  it("throws 502 and writes no registry when CF reports a per-track error (S7)", async () => {
    stubWithClient()
    stubTransaction()
    stubFence(fakeEndpoint({ id: "callep_1", cfSessionId: "sess_1", mediaIncarnation: "inc_1" }))
    const setTracks = spyOn(CallEndpointRepository, "setPublishedTracks").mockResolvedValue(fakeEndpoint())
    const bump = spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(4)
    const cf = fakeCloudflare({
      addLocalTracks: mock(async () => ({
        requiresImmediateRenegotiation: false,
        tracks: [{ trackName: "mic0", errorCode: "TRACK_REJECTED", errorDescription: "bad mid" }],
      })),
    })

    const promise = makeServiceWithCf(cf).publishTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
      sdp: { type: "offer", sdp: "o" },
      tracks: [{ kind: "mic", mid: "0", trackName: "mic0" }],
    })

    await expect(promise).rejects.toMatchObject({ status: 502, code: "CALL_MEDIA_PROVIDER_ERROR" })
    // A failed track is never written into the registry as pullable, and no roster bump fires.
    expect(setTracks).not.toHaveBeenCalled()
    expect(bump).not.toHaveBeenCalled()
  })
})

describe("CallService.closeTracks", () => {
  afterEach(() => mock.restore())

  it("should prune the registry and bump the roster when CF tracks/close fails", async () => {
    stubWithClient()
    stubTransaction()
    stubFence(
      fakeEndpoint({
        id: "callep_1",
        cfSessionId: "sess_1",
        mediaIncarnation: "inc_1",
        publishedTracks: [
          { kind: "mic", trackName: "mic0" },
          { kind: "camera", trackName: "cam0" },
        ],
      })
    )
    const setTracks = spyOn(CallEndpointRepository, "setPublishedTracks").mockResolvedValue(fakeEndpoint())
    spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(6)
    spyOn(CallParticipantRepository, "listRoster").mockResolvedValue([])
    const cf = fakeCloudflare({
      closeTracks: mock(async () => {
        throw new CloudflareRealtimeError("close failed", { status: 500, code: "CF_HTTP_ERROR" })
      }),
    })

    const result = await makeServiceWithCf(cf).closeTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_1",
      mediaIncarnation: "inc_1",
      mids: ["1"],
      unpublishKinds: ["camera"],
    })

    expect({
      cf: result.cf,
      rosterVersion: result.snapshot?.rosterVersion,
      registryWrites: setTracks.mock.calls.map(([, params]) => params.publishedTracks),
    }).toEqual({ cf: null, rosterVersion: 6, registryWrites: [[{ kind: "mic", trackName: "mic0" }]] })
  })
})

describe("CallService.joinCall — incarnation rebind", () => {
  afterEach(() => mock.restore())

  it("re-binds a reconnecting endpoint to the same epoch on a reload (new incarnation)", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(accessModule, "checkCallAccess").mockResolvedValue({ call: fakeCall() })
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallParticipantRepository, "countJoined").mockResolvedValue(0)
    spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())
    spyOn(CallEndpointRepository, "findLiveByParticipant").mockResolvedValue(
      fakeEndpoint({ id: "callep_old", epoch: 5, status: "reconnecting", mediaIncarnation: "inc_old" })
    )
    // A reload mints a new incarnation, so rebind drops the previous incarnation's
    // dead CF session (cfSessionId null) — createEndpointCfSession then mints fresh
    // instead of short-circuiting on the stale id (INV-41).
    const rebind = spyOn(CallEndpointRepository, "rebind").mockResolvedValue(
      fakeEndpoint({
        id: "callep_old",
        epoch: 5,
        connectionSeq: 6,
        status: "connected",
        mediaIncarnation: "inc_new",
        cfSessionId: null,
      })
    )
    const insert = spyOn(CallEndpointRepository, "insert").mockResolvedValue(fakeEndpoint())
    spyOn(CallInvitationRepository, "acceptRingingForUser").mockResolvedValue([])

    const result = await makeService().joinCall({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_a",
      mediaIncarnation: "inc_new",
    })

    expect(rebind).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "callep_old", mediaIncarnation: "inc_new" })
    )
    expect(insert).not.toHaveBeenCalled()
    expect({ endpoint: result.endpoint, supersededEndpointId: result.supersededEndpointId }).toMatchObject({
      endpoint: { id: "callep_old", epoch: 5, cfSessionId: null },
      supersededEndpointId: null,
    })
  })
})

describe("CallService.markEndpointReconnecting", () => {
  afterEach(() => mock.restore())

  it("skips the bump on a stale fence (a fast reconnect already re-bound the endpoint)", async () => {
    stubTransaction()
    spyOn(CallEndpointRepository, "findById").mockResolvedValue(fakeEndpoint({ id: "callep_1", callId: "call_1" }))
    spyOn(CallRepository, "findByIdForUpdate").mockResolvedValue(fakeCall())
    spyOn(CallEndpointRepository, "markReconnecting").mockResolvedValue(null)
    const bump = spyOn(CallRepository, "bumpRosterVersion").mockResolvedValue(3)

    const result = await makeService().markEndpointReconnecting({
      workspaceId: "ws_1",
      endpointId: "callep_1",
      epoch: 2,
      connectionSeq: 0,
    })

    expect(result).toBeNull()
    expect(bump).not.toHaveBeenCalled()
  })
})

describe("CallService.pullTracks — pull authorization (S1)", () => {
  afterEach(() => mock.restore())

  it("rejects a ref belonging to another call's session with 403 and makes no CF call", async () => {
    stubWithClient()
    stubFence(fakeEndpoint({ id: "callep_self", cfSessionId: "sess_self", mediaIncarnation: "inc_1" }))
    // Only this call's own peer is live; the requested session was learned elsewhere.
    spyOn(CallEndpointRepository, "listLiveByCall").mockResolvedValue([
      fakeEndpoint({ id: "callep_self", cfSessionId: "sess_self" }),
      fakeEndpoint({
        id: "callep_peer",
        cfSessionId: "sess_peer",
        publishedTracks: [{ kind: "mic", trackName: "mic0" }],
      }),
    ])
    const cf = fakeCloudflare()

    const promise = makeServiceWithCf(cf).pullTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_self",
      mediaIncarnation: "inc_1",
      tracks: [{ location: "remote", sessionId: "sess_from_call_b", trackName: "mic0" }],
    })

    await expect(promise).rejects.toMatchObject({ status: 403, code: "CALL_PULL_FORBIDDEN" })
    expect(cf.pullRemoteTracks).not.toHaveBeenCalled()
  })

  it("rejects pulling the caller's own published track (own endpoint excluded from the allowed set)", async () => {
    stubWithClient()
    stubFence(fakeEndpoint({ id: "callep_self", cfSessionId: "sess_self", mediaIncarnation: "inc_1" }))
    spyOn(CallEndpointRepository, "listLiveByCall").mockResolvedValue([
      fakeEndpoint({
        id: "callep_self",
        cfSessionId: "sess_self",
        publishedTracks: [{ kind: "mic", trackName: "self0" }],
      }),
    ])
    const cf = fakeCloudflare()

    const promise = makeServiceWithCf(cf).pullTracks({
      workspaceId: "ws_1",
      callId: "call_1",
      userId: "usr_1",
      endpointId: "callep_self",
      mediaIncarnation: "inc_1",
      tracks: [{ location: "remote", sessionId: "sess_self", trackName: "self0" }],
    })

    await expect(promise).rejects.toMatchObject({ status: 403, code: "CALL_PULL_FORBIDDEN" })
    expect(cf.pullRemoteTracks).not.toHaveBeenCalled()
  })
})

describe("CallService.startCall — expectedCallId ring-acceptance guard (S11)", () => {
  afterEach(() => mock.restore())

  it("409 CALL_ENDED when the call it would re-enter differs from expectedCallId", async () => {
    stubTransaction()
    spyOn(streamsModule, "assertStreamWritable").mockResolvedValue({
      target: { id: "stream_1", type: "channel" },
    } as never)
    spyOn(streamsModule, "checkStreamAccess").mockResolvedValue({ id: "stream_1", type: "channel" } as never)
    spyOn(CallRepository, "insertIfNoActiveCall").mockResolvedValue(null)
    spyOn(CallRepository, "findOpenByStream").mockResolvedValue(fakeCall({ id: "call_current" }))
    const admit = spyOn(CallParticipantRepository, "admit").mockResolvedValue(fakeParticipant())

    const promise = makeService().startCall({
      workspaceId: "ws_1",
      streamId: "stream_1",
      userId: "usr_a",
      mode: "video",
      expectedCallId: "call_expected",
    })

    await expect(promise).rejects.toMatchObject({ status: 409, code: "CALL_ENDED" })
    // Rejected before any membership admission.
    expect(admit).not.toHaveBeenCalled()
  })
})
