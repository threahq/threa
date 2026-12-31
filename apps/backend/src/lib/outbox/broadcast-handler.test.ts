import { afterEach, beforeEach, describe, expect, it, mock, spyOn, test } from "bun:test"
import { OutboxRepository } from "./repository"
import { mockCursorLock } from "./cursor-lock.test-helper"
import { BroadcastHandler } from "./broadcast-handler"
import * as syncModule from "../../features/sync"
import * as workspacesModule from "../../features/workspaces"
import { UserRepository } from "../../features/workspaces"
import { WorkspaceUserPermissionsRepository } from "../../features/workspace-authz"
import type { ProcessResult } from "@threahq/backend-common"
import type { OutboxEvent } from "./repository"

interface MockEmitChain {
  to: (room: string) => MockEmitChain
  emit: ReturnType<typeof mock>
}

function createMockIo() {
  const emitChains: Array<{ room: string; eventType: string; payload: unknown; namespace?: string }> = []

  const makeRoomChain = (room: string, namespace?: string): MockEmitChain => {
    const rooms = [room]
    const chain: MockEmitChain = {
      to(nextRoom: string) {
        rooms.push(nextRoom)
        return chain
      },
      emit: mock((eventType: string, payload: unknown) => {
        for (const target of rooms) emitChains.push({ room: target, eventType, payload, namespace })
      }),
    }
    return chain
  }

  const makeRoomsChain = (rooms: string | string[]): MockEmitChain => {
    const roomList = Array.isArray(rooms) ? rooms : [rooms]
    const chain: MockEmitChain = {
      to(room: string) {
        roomList.push(room)
        return chain
      },
      emit: mock((eventType: string, payload: unknown) => {
        for (const room of roomList) {
          emitChains.push({ room, eventType, payload })
        }
      }),
    }
    return chain
  }

  const roomMoves: Array<{ room: string; leave?: string[]; join?: string[] }> = []
  const namespaceCache = new Map<string, { to: (room: string) => MockEmitChain }>()
  const io = {
    to: mock((rooms: string | string[]): MockEmitChain => makeRoomsChain(rooms)),
    in: (room: string) => ({
      socketsLeave: (leave: string[]) => roomMoves.push({ room, leave }),
      socketsJoin: (join: string[]) => roomMoves.push({ room, join }),
    }),
    of: mock((namespace: string) => {
      let ns = namespaceCache.get(namespace)
      if (!ns) {
        ns = { to: (room: string) => makeRoomChain(room, namespace) }
        namespaceCache.set(namespace, ns)
      }
      return ns
    }),
  }

  return { io, emitChains, roomMoves }
}

function createHandler() {
  const completed = mockCursorLock()
  const { io, emitChains, roomMoves } = createMockIo()
  const botNamespace = io.of("/bot")
  const handler = new BroadcastHandler({} as any, io as any, botNamespace as any, { debounceMs: 0, maxWaitMs: 0 })
  return { handler, completed, io, emitChains, roomMoves }
}

function makeEvent(id: bigint, eventType: string, payload: Record<string, unknown>): OutboxEvent {
  return { id, eventType, payload, createdAt: new Date() } as unknown as OutboxEvent
}

describe("BroadcastHandler", () => {
  beforeEach(() => {
    spyOn(syncModule, "appendToSyncLog").mockResolvedValue(new Map())
    spyOn(workspacesModule, "listGuestViewers").mockResolvedValue(new Map())
    spyOn(WorkspaceUserPermissionsRepository, "getByWorkspaceAndUser").mockResolvedValue(null)
  })

  afterEach(() => {
    mock.restore()
  })

  it("should move a member's tabs by their current role when a profile event read before a demotion dispatches after it", async () => {
    const event = makeEvent(1n, "workspace_user:updated", {
      workspaceId: "ws_1",
      user: { id: "usr_alice", role: "admin" },
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    spyOn(UserRepository, "findById").mockResolvedValue({ id: "usr_alice", role: "member" } as never)

    const { handler, completed, roomMoves } = createHandler()
    handler.handle()
    await completed

    expect(roomMoves).toEqual([
      {
        room: "ws:ws_1:user:usr_alice",
        leave: ["ws:ws_1:permission:members:write", "ws:ws_1:permission:workspace:admin"],
      },
      { room: "ws:ws_1:user:usr_alice", join: ["ws:ws_1:permission:workspace:browse"] },
    ])
  })

  it("should deliver a workspace user event to the guests who read with the user, in the rooms and the sync log but not the payload", async () => {
    const event = makeEvent(1n, "workspace_user:updated", {
      workspaceId: "ws_1",
      user: { id: "usr_alice", role: "member" },
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    spyOn(UserRepository, "findById").mockResolvedValue({ id: "usr_alice", role: "member" } as never)
    const audienceSpy = spyOn(workspacesModule, "listGuestViewers").mockResolvedValue(
      new Map([["usr_alice", ["usr_guest"]]])
    )
    const appendSpy = spyOn(syncModule, "appendToSyncLog").mockResolvedValue(new Map())

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect({
      audienceQuery: audienceSpy.mock.calls.map((call) => call.slice(1)),
      loggedGroups: appendSpy.mock.calls[0]?.[2].map((entry) => entry.groups),
      rooms: emitChains.map((emitted) => emitted.room).sort(),
      payloads: emitChains.map((emitted) => emitted.payload),
    }).toEqual({
      audienceQuery: [["ws_1", ["usr_alice"]]],
      loggedGroups: [["permission:workspace:browse", "user:usr_alice", "user:usr_guest"]],
      rooms: ["ws:ws_1:permission:workspace:browse", "ws:ws_1:user:usr_alice", "ws:ws_1:user:usr_guest"],
      payloads: [event.payload, event.payload, event.payload],
    })
  })

  it("should emit an already logged event to the groups it was logged with, not those resolved on retry", async () => {
    const event = makeEvent(1n, "workspace_user:updated", {
      workspaceId: "ws_1",
      user: { id: "usr_alice", role: "member" },
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    spyOn(UserRepository, "findById").mockResolvedValue({ id: "usr_alice", role: "member" } as never)
    spyOn(workspacesModule, "listGuestViewers").mockResolvedValue(new Map([["usr_alice", ["usr_new_guest"]]]))
    spyOn(syncModule, "appendToSyncLog").mockResolvedValue(
      new Map([[1n, { syncId: 7n, groups: ["permission:workspace:browse", "user:usr_alice", "user:usr_old_guest"] }]])
    )

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains.map((emitted) => emitted.room).sort()).toEqual([
      "ws:ws_1:permission:workspace:browse",
      "ws:ws_1:user:usr_alice",
      "ws:ws_1:user:usr_old_guest",
    ])
  })

  it("should emit command event to stream room", async () => {
    const event = makeEvent(1n, "command:dispatched", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "usr_bob",
      event: { id: "evt_1" },
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains).toContainEqual({
      room: "ws:ws_1:stream:stream_1",
      eventType: "command:dispatched",
      payload: event.payload,
    })
  })

  it("should emit stream:member_added to both stream room and user room", async () => {
    const event = makeEvent(1n, "stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      memberId: "usr_dave",
      stream: { id: "stream_1" },
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains).toContainEqual({
      room: "ws:ws_1:stream:stream_1",
      eventType: "stream:member_added",
      payload: event.payload,
    })
    expect(emitChains).toContainEqual({
      room: "ws:ws_1:user:usr_dave",
      eventType: "stream:member_added",
      payload: event.payload,
    })
  })

  it("should emit doc:updated to the doc room and its grant-only readers room without logging it, while a sibling message is logged", async () => {
    const message = makeEvent(1n, "message:created", {
      workspaceId: "ws_1",
      streamId: "stream_host",
      event: { id: "evt_1" },
    })
    const docUpdate = makeEvent(2n, "doc:updated", {
      workspaceId: "ws_1",
      streamId: "stream_doc",
      seq: 3,
      update: "AQID",
      touchedBlockIds: ["blk_1"],
      actorId: "usr_alice",
      actorType: "user",
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([message, docUpdate])
    const appendSpy = spyOn(syncModule, "appendToSyncLog").mockResolvedValue(new Map())

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect({
      logged: appendSpy.mock.calls.flatMap((call) => call[2].map((entry) => entry.eventType)),
      emitted: emitChains.filter((emitted) => emitted.eventType === "doc:updated"),
    }).toEqual({
      logged: ["message:created"],
      emitted: [
        { room: "ws:ws_1:stream:stream_doc", eventType: "doc:updated", payload: docUpdate.payload },
        { room: "ws:ws_1:doc-readers:stream_doc", eventType: "doc:updated", payload: docUpdate.payload },
      ],
    })
  })

  it("should continue processing when individual event broadcast throws", async () => {
    const event1 = makeEvent(1n, "message:created", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      event: { id: "evt_1" },
    })
    const event2 = makeEvent(2n, "message:created", {
      workspaceId: "ws_1",
      streamId: "stream_2",
      event: { id: "evt_2" },
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event1, event2])

    let result: ProcessResult | undefined
    const completed = mockCursorLock((r) => {
      result = r
    })

    const { io } = createMockIo()
    const botNamespace = io.of("/bot")
    const handler = new BroadcastHandler({} as any, io as any, botNamespace as any, { debounceMs: 0, maxWaitMs: 0 })
    handler.handle()
    await completed

    expect(result).toEqual({ status: "processed", processedIds: [1n, 2n] })
  })

  it("fans stream:delegation_created to the stream room AND nudges the workspace runtime room (5.4 push)", async () => {
    const event = makeEvent(1n, "stream:delegation_created", {
      workspaceId: "ws_1",
      streamId: "stream_a",
      event: {
        id: "event_1",
        streamId: "stream_a",
        eventType: "delegation:created",
        payload: { delegationId: "dlg_1", title: "Fix the build", brief: "…", contextRefs: [] },
      },
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains.some((e) => e.room === "ws:ws_1:stream:stream_a")).toBe(true)
    expect(emitChains).toContainEqual({
      room: "bot:ws_1",
      eventType: "delegation:available",
      payload: { workspaceId: "ws_1", streamId: "stream_a", delegationId: "dlg_1", title: "Fix the build" },
      namespace: "/bot",
    })
  })

  it("re-nudges when a delegation status patch reopens it", async () => {
    const event = makeEvent(1n, "stream:delegation_status_changed", {
      workspaceId: "ws_1",
      streamId: "stream_a",
      event: {
        id: "event_1",
        streamId: "stream_a",
        eventType: "delegation:status_changed",
        payload: { delegationId: "dlg_1", status: "open" },
      },
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed
    expect(emitChains).toContainEqual({
      room: "bot:ws_1",
      eventType: "delegation:available",
      payload: { workspaceId: "ws_1", streamId: "stream_a", delegationId: "dlg_1", title: undefined },
      namespace: "/bot",
    })
  })

  test("should announce a delegation to runtimes when its bot access is approved, and not when it is denied", async () => {
    const accessEvent = (id: bigint, status: string, delegationId: string) =>
      makeEvent(id, "stream:bot_access_status_changed", {
        workspaceId: "ws_1",
        streamId: "stream_a",
        event: {
          id: `event_${id}`,
          streamId: "stream_a",
          eventType: "bot_access:status_changed",
          payload: { status, delegationId, delegationTitle: "Fix the build" },
        },
      })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([
      accessEvent(1n, "denied", "dlg_denied"),
      accessEvent(2n, "approved", "dlg_approved"),
    ])
    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains.filter(({ eventType }) => eventType === "delegation:available")).toEqual([
      {
        room: "bot:ws_1",
        eventType: "delegation:available",
        payload: { workspaceId: "ws_1", streamId: "stream_a", delegationId: "dlg_approved", title: "Fix the build" },
        namespace: "/bot",
      },
    ])
  })

  it("routes bot_invocation:available with no steering to the per-bot room", async () => {
    const event = makeEvent(1n, "bot_invocation:available", {
      workspaceId: "ws_1",
      botId: "bot_alice",
      invocationId: "inv_1",
      requiredCapability: "active-scratchpad",
      targetInstanceId: null,
      targetRuntimeSessionId: null,
      createdAt: new Date().toISOString(),
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains).toContainEqual({
      room: "bot:ws_1:bot:bot_alice",
      eventType: "bot_invocation:available",
      payload: event.payload,
      namespace: "/bot",
    })
  })

  it("routes bot_invocation:available with targetRuntimeSessionId to the per-session room", async () => {
    const event = makeEvent(3n, "bot_invocation:available", {
      workspaceId: "ws_1",
      botId: "bot_alice",
      invocationId: "inv_3",
      requiredCapability: "active-scratchpad",
      targetInstanceId: "inst_42",
      targetRuntimeSessionId: "sess_99",
      createdAt: new Date().toISOString(),
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(
      emitChains.filter((entry) => entry.eventType === "bot_invocation:available" && entry.namespace === "/bot")
    ).toEqual([
      {
        room: "bot:ws_1:bot:bot_alice:session:sess_99",
        eventType: "bot_invocation:available",
        payload: event.payload,
        namespace: "/bot",
      },
      {
        room: "bot:ws_1:bot:bot_alice:supervisor",
        eventType: "bot_invocation:available",
        payload: event.payload,
        namespace: "/bot",
      },
    ])
  })

  it("should route bot:session_restored to the session, instance and supervisor rooms when a session is restored", async () => {
    const event = makeEvent(9n, "bot:session_restored", {
      workspaceId: "ws_1",
      botId: "bot_alice",
      instanceId: "inst_42",
      runtimeSessionId: "sess_99",
      rootStreamId: "stream_root",
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains.filter((entry) => entry.eventType === "bot:session_restored").map((entry) => entry.room)).toEqual(
      [
        "bot:ws_1:bot:bot_alice:session:sess_99",
        "bot:ws_1:bot:bot_alice:instance:inst_42",
        "bot:ws_1:bot:bot_alice:supervisor",
      ]
    )
  })

  it("narrows bot:resync routing by the most-specific target", async () => {
    const events = [
      makeEvent(5n, "bot:resync", {
        workspaceId: "ws_1",
        botId: null,
        instanceId: null,
        reason: "admin",
      }),
      makeEvent(6n, "bot:resync", {
        workspaceId: "ws_1",
        botId: "bot_alice",
        instanceId: null,
        reason: "key_rotated",
      }),
      makeEvent(7n, "bot:resync", {
        workspaceId: "ws_1",
        botId: "bot_alice",
        instanceId: "inst_42",
        reason: "instance_kicked",
      }),
    ]

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue(events)

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    const resyncEmits = emitChains.filter((e) => e.eventType === "bot:resync")
    expect(resyncEmits.map((e) => e.room)).toEqual([
      "bot:ws_1",
      "bot:ws_1:bot:bot_alice",
      "bot:ws_1:bot:bot_alice:instance:inst_42",
    ])
    expect(resyncEmits.every((e) => e.namespace === "/bot")).toBe(true)
  })

  it("sequences the batch into the sync log per workspace, in outbox order, before emitting", async () => {
    const event1 = makeEvent(1n, "message:created", { workspaceId: "ws_1", streamId: "stream_1", event: { id: "e1" } })
    const event2 = makeEvent(2n, "message:created", { workspaceId: "ws_2", streamId: "stream_9", event: { id: "e2" } })
    const event3 = makeEvent(3n, "stream:activity", { workspaceId: "ws_1", streamId: "stream_1" })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event1, event2, event3])
    const appendSpy = spyOn(syncModule, "appendToSyncLog").mockImplementation(
      async (_pool, _workspaceId, entries) =>
        new Map(entries.map((e, i) => [e.outboxEventId, { syncId: BigInt(100 + i), groups: e.groups }]))
    )

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    const callsByWorkspace = new Map(appendSpy.mock.calls.map((call) => [call[1], call[2]]))
    expect(callsByWorkspace.get("ws_1")).toEqual([
      { outboxEventId: 1n, eventType: "message:created", groups: ["stream:stream_1"], payload: event1.payload },
      { outboxEventId: 3n, eventType: "stream:activity", groups: ["stream:stream_1"], payload: event3.payload },
    ])
    expect(callsByWorkspace.get("ws_2")).toEqual([
      { outboxEventId: 2n, eventType: "message:created", groups: ["stream:stream_9"], payload: event2.payload },
    ])

    expect(emitChains).toContainEqual({
      room: "ws:ws_1:stream:stream_1",
      eventType: "message:created",
      payload: { ...event1.payload, syncId: "100" },
    })
    expect(emitChains).toContainEqual({
      room: "ws:ws_1:stream:stream_1",
      eventType: "stream:activity",
      payload: { ...event3.payload, syncId: "101" },
    })
  })

  it("keeps bot-scoped events off the sync log", async () => {
    const event = makeEvent(1n, "bot_invocation:available", {
      workspaceId: "ws_1",
      botId: "bot_1",
      invocationId: "inv_1",
    })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    const appendSpy = spyOn(syncModule, "appendToSyncLog").mockResolvedValue(new Map())

    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(appendSpy.mock.calls).toHaveLength(0)
    expect(emitChains).toContainEqual({
      room: "bot:ws_1:bot:bot_1",
      eventType: "bot_invocation:available",
      payload: event.payload,
      namespace: "/bot",
    })
  })

  it("returns an error without emitting when sequencing fails, so the batch is retried", async () => {
    const event = makeEvent(1n, "message:created", { workspaceId: "ws_1", streamId: "stream_1", event: { id: "e1" } })

    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event])
    spyOn(syncModule, "appendToSyncLog").mockRejectedValue(new Error("sync log unavailable"))

    let result: ProcessResult | undefined
    const completed = mockCursorLock((r) => {
      result = r
    })

    const { io, emitChains } = createMockIo()
    const botNamespace = io.of("/bot")
    const handler = new BroadcastHandler({} as any, io as any, botNamespace as any, { debounceMs: 0, maxWaitMs: 0 })
    handler.handle()
    await completed

    expect(result?.status).toBe("error")
    expect(emitChains).toHaveLength(0)
  })

  it("routes metadata-only invocation controls by session, instance, then bot and drops malformed payloads without stalling the batch", async () => {
    const base = { workspaceId: "ws_1", botId: "bot_1", invocationId: "binv_1", sourceRevision: 2 }
    const events = [
      makeEvent(10n, "bot_invocation:input_updated", {
        ...base,
        targetInstanceId: "inst_1",
        targetRuntimeSessionId: "sess_1",
      }),
      makeEvent(11n, "bot_invocation:input_updated", {
        ...base,
        targetInstanceId: "inst_1",
        targetRuntimeSessionId: null,
      }),
      makeEvent(12n, "bot_invocation:cancelled", {
        ...base,
        targetInstanceId: null,
        targetRuntimeSessionId: null,
        reason: "source_deleted",
      }),
      makeEvent(13n, "bot_invocation:input_updated", {
        ...base,
        sourceRevision: -1,
        promptMarkdown: "must not leak",
        targetInstanceId: null,
        targetRuntimeSessionId: null,
      }),
      makeEvent(14n, "bot_invocation:cancelled", {
        ...base,
        targetInstanceId: null,
        targetRuntimeSessionId: null,
        reason: "invented",
      }),
      makeEvent(15n, "bot_invocation:cancelled", {
        ...base,
        targetInstanceId: null,
        targetRuntimeSessionId: null,
        reason: "input_stale",
      }),
    ]
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue(events)
    const { handler, completed, emitChains } = createHandler()
    handler.handle()
    await completed

    expect(emitChains.filter((entry) => entry.eventType.startsWith("bot_invocation:"))).toEqual([
      {
        room: "bot:ws_1:bot:bot_1:session:sess_1",
        eventType: "bot_invocation:input_updated",
        payload: events[0]!.payload,
        namespace: "/bot",
      },
      {
        room: "bot:ws_1:bot:bot_1:instance:inst_1",
        eventType: "bot_invocation:input_updated",
        payload: events[1]!.payload,
        namespace: "/bot",
      },
      {
        room: "bot:ws_1:bot:bot_1",
        eventType: "bot_invocation:cancelled",
        payload: events[2]!.payload,
        namespace: "/bot",
      },
      {
        room: "bot:ws_1:bot:bot_1",
        eventType: "bot_invocation:cancelled",
        payload: events[5]!.payload,
        namespace: "/bot",
      },
    ])
    expect(JSON.stringify(emitChains)).not.toContain("must not leak")
  })
})
