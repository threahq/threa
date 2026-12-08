import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test"
import type { LinkPreviewSummary } from "@threahq/types"
import type { Request, Response } from "express"
import type { StreamEvent } from "./event-repository"
import { createStreamHandlers } from "./handlers"
import { applyLinkPreviewStateToEvents } from "./bootstrap-enrichment"
import type { StreamService } from "./service"
import * as agentsBarrel from "../agents"
import { StreamPreviewHistoryService } from "./preview-history-service"
import { readAuditSubjects } from "../access-log"
import { UserE2eKeysRepository } from "../user-e2e-keys"

function createMessageEvent(messageId: string): StreamEvent {
  return {
    id: `evt_${messageId}`,
    streamId: "stream_1",
    sequence: 1n,
    broadcastSequence: 1n,
    eventType: "message_created",
    actorId: "user_1",
    actorType: "user",
    createdAt: new Date(),
    payload: {
      messageId,
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "hello",
    },
  }
}

describe("applyLinkPreviewStateToEvents", () => {
  it("attaches preview summaries to matching message events", () => {
    const preview: LinkPreviewSummary = {
      id: "preview_1",
      url: "https://example.com/article",
      title: "Preview title",
      description: null,
      imageUrl: null,
      faviconUrl: null,
      siteName: "Example",
      contentType: "website",
      position: 0,
    }

    const [event] = applyLinkPreviewStateToEvents(
      [createMessageEvent("msg_1")],
      new Map([["msg_1", [preview]]]),
      new Set()
    )

    expect((event.payload as { linkPreviews?: LinkPreviewSummary[] }).linkPreviews).toEqual([preview])
  })
})

describe("createStreamHandlers.previewHistory", () => {
  it("should audit delivered numeric ranges and every denied missing or empty stream", async () => {
    const results = [
      { streamId: "stream_ok", status: 200, history: { events: [{ sequence: "10" }, { sequence: "2" }] } },
      { streamId: "stream_denied", status: 403, code: "FORBIDDEN" },
      { streamId: "stream_missing", status: 404, code: "NOT_FOUND" },
      { streamId: "stream_empty", status: 200, history: { events: [] } },
    ]
    const spy = spyOn(StreamPreviewHistoryService.prototype, "get").mockResolvedValue({ results } as Awaited<
      ReturnType<StreamPreviewHistoryService["get"]>
    >)
    const handlers = createStreamHandlers({} as Parameters<typeof createStreamHandlers>[0])
    const json = mock(() => undefined)
    const res = { json, locals: {} } as unknown as Response
    try {
      await handlers.previewHistory(
        { body: { streamIds: results.map((r) => r.streamId) }, workspaceId: "ws_1", user: { id: "usr_1" } } as Request,
        res
      )
      // A refused id must never read as a subject of the successful read: the
      // delivered-but-empty stream stays a subject, the refusals are denials.
      expect(readAuditSubjects(res)).toEqual([
        { type: "stream", id: "stream_ok", fromSeq: 2, toSeq: 10 },
        { type: "stream", id: "stream_empty" },
      ])
      expect(res.locals.auditDenials).toEqual([
        { status: 403, subject: { type: "stream", id: "stream_denied" } },
        { status: 404, subject: { type: "stream", id: "stream_missing" } },
      ])
      expect(json).toHaveBeenCalledWith({ results })
    } finally {
      spy.mockRestore()
    }
  })
})

describe("createStreamHandlers.updateToolPolicy", () => {
  const scratchpad = { id: "stream_sp", workspaceId: "ws_1", type: "scratchpad", createdBy: "user_owner" }

  function makeRes() {
    const captured: { status: number; body: unknown } = { status: 200, body: undefined }
    const res = {
      status(code: number) {
        captured.status = code
        return res
      },
      json(body: unknown) {
        captured.body = body
        return res
      },
    }
    return { res: res as unknown as Response, captured }
  }

  function makeHandlers(streamService: Partial<StreamService>) {
    return createStreamHandlers({ streamService } as unknown as Parameters<typeof createStreamHandlers>[0])
  }

  function makeReq(body: unknown, callerId = "user_owner"): Request {
    return {
      user: { id: callerId },
      workspaceId: "ws_1",
      params: { streamId: "stream_sp" },
      body,
    } as unknown as Request
  }

  it("lets the scratchpad owner set the policy and echoes it back", async () => {
    const setStreamToolPolicy = mock(async (_ws: string, _s: string, policy: unknown) => policy)
    const handlers = makeHandlers({
      validateStreamAccess: mock(async () => scratchpad) as unknown as StreamService["validateStreamAccess"],
      setStreamToolPolicy: setStreamToolPolicy as unknown as StreamService["setStreamToolPolicy"],
    })
    const { res, captured } = makeRes()

    await handlers.updateToolPolicy(makeReq({ allowedCategories: ["web"] }), res)

    expect(setStreamToolPolicy).toHaveBeenCalledWith("ws_1", "stream_sp", ["web"], {
      kind: "user",
      userId: "user_owner",
    })
    expect(captured.body).toEqual({ data: { allowedToolCategories: ["web"] } })
  })

  it("rejects a non-owner with 403 and never writes", async () => {
    const setStreamToolPolicy = mock(async () => {
      throw Object.assign(new Error("forbidden"), { status: 403, code: "FORBIDDEN" })
    })
    const handlers = makeHandlers({
      validateStreamAccess: mock(async () => ({
        ...scratchpad,
        createdBy: "user_other",
      })) as unknown as StreamService["validateStreamAccess"],
      setStreamToolPolicy: setStreamToolPolicy as unknown as StreamService["setStreamToolPolicy"],
    })
    const { res } = makeRes()

    await expect(handlers.updateToolPolicy(makeReq({ allowedCategories: ["web"] }), res)).rejects.toMatchObject({
      status: 403,
    })
    expect(setStreamToolPolicy).toHaveBeenCalled()
  })
})

describe("createStreamHandlers.update — DM memoryMode", () => {
  const dm = { id: "stream_dm", workspaceId: "ws_1", type: "dm", createdBy: "user_a" }

  function makeRes() {
    const captured: { status: number; body: unknown } = { status: 200, body: undefined }
    const res = {
      status(code: number) {
        captured.status = code
        return res
      },
      json(body: unknown) {
        captured.body = body
        return res
      },
    }
    return { res: res as unknown as Response, captured }
  }

  function makeHandlers(streamService: Partial<StreamService>) {
    return createStreamHandlers({ streamService } as unknown as Parameters<typeof createStreamHandlers>[0])
  }

  function makeReq(body: unknown): Request {
    return {
      user: { id: "user_a" },
      workspaceId: "ws_1",
      params: { streamId: "stream_dm" },
      body,
    } as unknown as Request
  }

  it("still rejects a DM visibility change and never writes", async () => {
    const updateStream = mock(async () => dm)
    const handlers = makeHandlers({
      validateStreamAccess: mock(async () => dm) as unknown as StreamService["validateStreamAccess"],
      updateStream: updateStream as unknown as StreamService["updateStream"],
    })
    const { res } = makeRes()

    await expect(handlers.update(makeReq({ visibility: "public" }), res)).rejects.toMatchObject({ status: 400 })
    expect(updateStream).not.toHaveBeenCalled()
  })
})

describe("createStreamHandlers.create — allowedToolCategories", () => {
  function makeRes() {
    const captured: { status: number; body: unknown } = { status: 200, body: undefined }
    const res = {
      status(code: number) {
        captured.status = code
        return res
      },
      json(body: unknown) {
        captured.body = body
        return res
      },
    }
    return { res: res as unknown as Response, captured }
  }

  function makeHandlers(streamService: Partial<StreamService>) {
    return createStreamHandlers({ streamService, pool: {} } as unknown as Parameters<typeof createStreamHandlers>[0])
  }

  function makeCreateReq(body: unknown): Request {
    return { user: { id: "user_owner" }, workspaceId: "ws_1", params: {}, body } as unknown as Request
  }

  let resolveSpy: ReturnType<typeof spyOn<typeof agentsBarrel, "resolveDefaultPersona">>
  let assertSpy: ReturnType<typeof spyOn<typeof agentsBarrel, "assertAssignablePersona">>

  beforeEach(() => {
    // A persona-less scratchpad create resolves the default and pins it. The
    // spies are shared across tests (bun returns the same instance) — clear them.
    resolveSpy = spyOn(agentsBarrel, "resolveDefaultPersona")
    resolveSpy.mockClear()
    resolveSpy.mockResolvedValue({ id: "persona_system_ariadne", status: "active" } as never)
    // An explicit client-supplied pin is validated against the caller before
    // create; default-allow so the non-personal-persona paths keep passing.
    assertSpy = spyOn(agentsBarrel, "assertAssignablePersona")
    assertSpy.mockClear()
    assertSpy.mockResolvedValue(undefined)
  })

  // The barrel spies replace live `../agents` bindings that sibling suites
  // (service.test.ts) call for real — restore them so the mock never leaks.
  afterEach(() => {
    resolveSpy.mockRestore()
    assertSpy.mockRestore()
  })

  it("rejects a thread body with NEITHER anchor and never creates", async () => {
    const create = mock(async () => ({ id: "stream_thread" }))
    const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
    const { res } = makeRes()

    await expect(
      handlers.create(makeCreateReq({ type: "thread", parentStreamId: "stream_channel" }), res)
    ).rejects.toMatchObject({ status: 400 })
    expect(create).not.toHaveBeenCalled()
  })

  it("should reject an e2e scratchpad create and never create when ownerKeyId is another user's or revoked", async () => {
    const create = mock(async () => ({ id: "stream_sp" }))
    const getByKeyId = spyOn(UserE2eKeysRepository, "getByKeyId")
    try {
      const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
      const keys = {
        foreign: { keyId: "uk_1", userId: "user_other", revokedAt: null },
        revoked: { keyId: "uk_1", userId: "user_owner", revokedAt: new Date("2026-12-01T00:00:00.000Z") },
      }
      const outcomes: Record<string, unknown> = {}
      for (const [name, key] of Object.entries(keys)) {
        getByKeyId.mockResolvedValueOnce(key as never)
        outcomes[name] = await handlers
          .create(makeCreateReq({ type: "scratchpad", e2eEnabled: true, e2eOwnerKeyId: "uk_1" }), makeRes().res)
          .then(
            () => "created",
            (error: { status?: number; code?: string }) => ({ status: error.status, code: error.code })
          )
      }

      expect({ outcomes, created: create.mock.calls.length }).toEqual({
        outcomes: {
          foreign: { status: 400, code: "E2E_KEY_INVALID" },
          revoked: { status: 400, code: "E2E_KEY_INVALID" },
        },
        created: 0,
      })
    } finally {
      getByKeyId.mockRestore()
    }
  })

  it("pins the resolved default persona when a scratchpad is created with no explicit pick", async () => {
    const create = mock(async (_params: { companionPersonaId?: string }) => ({ id: "stream_sp" }))
    resolveSpy.mockResolvedValue({ id: "persona_pinned_default", status: "active" } as never)
    const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
    const { res } = makeRes()

    await handlers.create(makeCreateReq({ type: "scratchpad" }), res)

    // The default is resolved ONCE at create (creator's pref → workspace → Ariadne)
    // and the concrete id is pinned — later default changes never touch this stream.
    expect(resolveSpy).toHaveBeenCalledWith({}, "ws_1", "user_owner")
    expect(create.mock.calls[0]![0].companionPersonaId).toBe("persona_pinned_default")
  })

  it("rejects an explicit pin the caller may not assign (foreign / another user's personal) and never creates", async () => {
    const create = mock(async () => ({ id: "stream_sp" }))
    assertSpy.mockRejectedValue(
      Object.assign(new Error("Persona not available"), { status: 400, code: "PERSONA_NOT_AVAILABLE" })
    )
    const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
    const { res } = makeRes()

    await expect(
      handlers.create(makeCreateReq({ type: "scratchpad", companionPersonaId: "persona_foreign" }), res)
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_NOT_AVAILABLE" })
    expect(create).not.toHaveBeenCalled()
  })

  it("forces Ariadne companion on an aside create, ignoring a client-sent persona", async () => {
    const create = mock(
      async (_params: { companionMode?: string; companionPersonaId?: string; parentAnchorId?: string }) => ({
        id: "stream_aside",
      })
    )
    const findBySlug = spyOn(agentsBarrel.PersonaRepository, "findBySlug").mockResolvedValue({
      id: "persona_system_ariadne",
    } as never)
    try {
      const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
      const { res, captured } = makeRes()

      await handlers.create(
        makeCreateReq({
          type: "aside",
          parentStreamId: "stream_channel",
          parentAnchorId: "msg_1",
          companionPersonaId: "persona_foreign",
        }),
        res
      )

      expect(captured.status).toBe(201)
      expect(assertSpy).not.toHaveBeenCalled()
      expect(create.mock.calls[0]![0]).toMatchObject({
        type: "aside",
        parentStreamId: "stream_channel",
        parentAnchorId: "msg_1",
        companionMode: "on",
        companionPersonaId: "persona_system_ariadne",
      })
    } finally {
      findBySlug.mockRestore()
    }
  })

  describe("binds the context bag to the aside", () => {
    it("rejects an aside whose bag carries a non-aside intent and never creates", async () => {
      const create = mock(async () => ({ id: "stream_aside" }))
      const handlers = makeHandlers({ create: create as unknown as StreamService["create"] })
      const { res } = makeRes()

      await expect(
        handlers.create(
          makeCreateReq({
            type: "aside",
            parentStreamId: "stream_host",
            contextBag: { intent: "discuss-thread", refs: [{ kind: "thread", streamId: "stream_host" }] },
          }),
          res
        )
      ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" })
      expect(create).not.toHaveBeenCalled()
    })
  })
})

describe("createStreamHandlers.markAsRead — access without membership", () => {
  function makeRes() {
    const captured: { status: number; body: unknown } = { status: 200, body: undefined }
    const res = {
      status(code: number) {
        captured.status = code
        return res
      },
      json(body: unknown) {
        captured.body = body
        return res
      },
    }
    return { res: res as unknown as Response, captured }
  }

  function makeHandlers(
    streamService: Partial<StreamService>,
    activityService: { markStreamActivityAsRead: (userId: string, streamId: string) => Promise<void> }
  ) {
    return createStreamHandlers({
      streamService,
      streamReadService: { markAsRead: streamService.markAsRead },
      activityService,
      pool: {},
    } as unknown as Parameters<typeof createStreamHandlers>[0])
  }

  function makeReq(): Request {
    return {
      user: { id: "usr_viewer" },
      workspaceId: "ws_1",
      params: { streamId: "stream_thread" },
      body: { lastEventId: "evt_1" },
    } as unknown as Request
  }

  it("returns null membership for a non-member viewer", async () => {
    const validateStreamAccess = mock(() => Promise.resolve({ id: "stream_thread" } as never))
    const markAsRead = mock(() =>
      Promise.resolve({
        membership: null,
        readState: { lastReadEventId: "evt_1", lastReadSequence: "42", lastReadAt: null },
        lastReadOrdinal: 7,
        readMessageIds: [],
        inboxHeld: true,
      })
    )
    const markStreamActivityAsRead = mock(() => Promise.resolve())
    const handlers = makeHandlers({ validateStreamAccess, markAsRead } as Partial<StreamService>, {
      markStreamActivityAsRead,
    })
    const { res, captured } = makeRes()

    await handlers.markAsRead(makeReq(), res)

    // Access (not membership) gates the read: a viewer who inherits thread
    // access from the root (INV-62) gets an activity-only read, not a 404.
    expect(captured.status).not.toBe(404)
    expect(captured.body).toEqual({
      membership: null,
      readState: { lastReadEventId: "evt_1", lastReadSequence: "42", lastReadAt: null },
      lastReadOrdinal: 7,
      readMessageIds: [],
      inboxHeld: true,
    })
    expect(markAsRead).toHaveBeenCalledWith("ws_1", "stream_thread", "usr_viewer", { eventId: "evt_1" })
  })

  it("returns null membership for a non-member unread — the same-class 404 is gone", async () => {
    const validateStreamAccess = mock(() => Promise.resolve({ id: "stream_thread" } as never))
    const markUnread = mock(() =>
      Promise.resolve({
        membership: null,
        readState: { lastReadEventId: "evt_0", lastReadSequence: "0", lastReadAt: null },
      })
    )
    const handlers = makeHandlers({ validateStreamAccess, markUnread } as Partial<StreamService>, {
      markStreamActivityAsRead: mock(() => Promise.resolve()),
    })
    const { res, captured } = makeRes()

    await handlers.markUnread(
      {
        user: { id: "usr_viewer" },
        workspaceId: "ws_1",
        params: { streamId: "stream_thread" },
        body: { messageId: "msg_1" },
      } as unknown as Request,
      res
    )

    // Access (not membership) gates the unread (INV-62): null membership is a
    // successful standalone-frontier regress, not a 404.
    expect(captured.status).not.toBe(404)
    expect(captured.body).toEqual({
      membership: null,
      readState: { lastReadEventId: "evt_0", lastReadSequence: "0", lastReadAt: null },
    })
  })
})

describe("createStreamHandlers.list — query filters", () => {
  async function listWith(query: Record<string, string | string[]>) {
    const calls: unknown[] = []
    const handlers = createStreamHandlers({
      streamService: {
        list: async (_workspaceId: string, _userId: string, filters: unknown) => {
          calls.push(filters)
          return [{ id: "stream_listed" }]
        },
      },
    } as unknown as Parameters<typeof createStreamHandlers>[0])
    let body: unknown
    const res = {
      json(payload: unknown) {
        body = payload
        return res
      },
    } as unknown as Response
    await handlers.list({ user: { id: "user_1" }, workspaceId: "ws_1", query } as unknown as Request, res)
    return { filters: calls[0] ?? "not queried", body }
  }

  it("hands the repository known stream types and archive statuses, and answers nothing when only unknown types were asked for", async () => {
    const listed = { streams: [{ id: "stream_listed" }] }

    expect({
      none: await listWith({}),
      emptyType: await listWith({ stream_type: "" }),
      oneType: await listWith({ stream_type: "dm" }),
      mixedTypes: await listWith({ stream_type: ["channel", "bogus"] }),
      unknownTypes: await listWith({ stream_type: ["bogus", "nope"] }),
      mixedStatuses: await listWith({ status: ["archived", "bogus"] }),
      unknownStatus: await listWith({ status: "bogus" }),
    }).toEqual({
      none: { filters: { types: undefined, archiveStatus: undefined }, body: listed },
      emptyType: { filters: { types: undefined, archiveStatus: undefined }, body: listed },
      oneType: { filters: { types: ["dm"], archiveStatus: undefined }, body: listed },
      mixedTypes: { filters: { types: ["channel"], archiveStatus: undefined }, body: listed },
      unknownTypes: { filters: "not queried", body: { streams: [] } },
      mixedStatuses: { filters: { types: undefined, archiveStatus: ["archived"] }, body: listed },
      unknownStatus: { filters: { types: undefined, archiveStatus: [] }, body: listed },
    })
  })
})

describe("createStreamHandlers.bootstrap", () => {
  const T0 = new Date("2026-12-08T10:00:00.000Z")
  const T1 = new Date("2026-12-08T10:01:00.000Z")

  type Thread = { threadId: string; replyCount: number }

  function makeBootstrap(
    stream: { id: string; type: string; parentStreamId: string | null },
    options: { readsDocWithoutGrant?: boolean; threads?: Map<string, Thread> } = {}
  ) {
    const threads = options.threads ?? new Map<string, Thread>()
    const streamService = {
      validateStreamAccess: mock(async () => stream),
      readsDocWithoutGrant: mock(async () => options.readsDocWithoutGrant ?? true),
      getStreamToolPolicy: mock(async () => null),
      getMembers: mock(async () => {
        setSystemTime(T1)
        return [{ memberId: "usr_member" }]
      }),
      getBotMemberIds: mock(async () => ["bot_member"]),
      getMembership: mock(async () => null),
      getViewerReadState: mock(async () => null),
      findArchivedAncestor: mock(async () => ({ streamId: "stream_host", archivedAt: T0 })),
      getEffectiveUnreadSummary: mock(async () => ({ unreadCount: 0, totalCount: 0 })),
      getViewerThreads: mock(async (_workspaceId: string, _stream: unknown, _userId: string, scope?: string[]) => ({
        threadDataMap: new Map([...threads].filter(([anchorId]) => !scope || scope.includes(anchorId))),
        threadSummaryMap: new Map(),
      })),
    }
    const streamConnectionService = {
      listConnectedWorkspaces: mock(async () => [{ workspaceId: "ws_partner", name: "Partner" }]),
    }
    const handlers = createStreamHandlers({
      pool: {},
      streamService,
      eventService: {
        getLatestSequence: mock(async () => 9n),
        listEvents: mock(async () => []),
        enrichBootstrapEvents: mock(async (events: unknown[]) => events),
      },
      linkPreviewService: {},
      botRuntimeService: {
        findLatestPresences: mock(async () => new Map()),
        findActivePiRemoteSessionsForBotsInStream: mock(async () => new Map()),
      },
      commandAvailabilityService: { listStreamCommands: mock(async () => []) },
      workspaceIntegrationService: { getAvailableToolCategories: mock(async () => []) },
      streamConnectionService,
    } as unknown as Parameters<typeof createStreamHandlers>[0])

    async function run(query: Record<string, string> = {}): Promise<Record<string, unknown>> {
      let body = ""
      const res = {
        locals: {},
        type() {
          return res
        },
        send(sent: string) {
          body = sent
          return res
        },
      }
      await handlers.bootstrap(
        {
          user: { id: "usr_viewer" },
          workspaceId: "ws_1",
          params: { streamId: stream.id },
          query,
        } as unknown as Request,
        res as unknown as Response
      )
      return (JSON.parse(body) as { data: Record<string, unknown> }).data
    }

    return { run, streamService, streamConnectionService }
  }

  beforeEach(() => {
    spyOn(agentsBarrel, "fetchStreamBag").mockResolvedValue({ bag: null, refs: [] } as never)
  })

  afterEach(() => {
    setSystemTime()
    mock.restore()
  })

  it("should stamp snapshotAt no later than the first bootstrap query starts", async () => {
    const { run } = makeBootstrap({ id: "stream_channel", type: "channel", parentStreamId: null })
    setSystemTime(T0)

    const body = await run()

    expect(body.snapshotAt).toBe(T0.toISOString())
  })

  it("should hide the host and members from a grant-only reader's stream bootstrap", async () => {
    const { run, streamService, streamConnectionService } = makeBootstrap(
      { id: "stream_doc", type: "doc", parentStreamId: "stream_host" },
      { readsDocWithoutGrant: false }
    )

    const body = await run()

    expect({
      members: body.members,
      botMemberIds: body.botMemberIds,
      connectedWorkspaces: body.connectedWorkspaces,
      archivedAncestor: body.archivedAncestor,
      hostReads:
        streamService.getMembers.mock.calls.length +
        streamService.getBotMemberIds.mock.calls.length +
        streamService.findArchivedAncestor.mock.calls.length +
        streamConnectionService.listConnectedWorkspaces.mock.calls.length,
    }).toEqual({ members: [], botMemberIds: [], connectedWorkspaces: [], archivedAncestor: null, hostReads: 0 })
  })

  it("should return threadStates for a thread whose parent is behind the cursor when syncMode is append", async () => {
    const { run } = makeBootstrap(
      { id: "stream_channel", type: "channel", parentStreamId: null },
      { threads: new Map([["msg_behind_cursor", { threadId: "stream_thread", replyCount: 3 }]]) }
    )

    const body = await run({ after: "5" })

    expect({ syncMode: body.syncMode, threadStates: body.threadStates }).toEqual({
      syncMode: "append",
      threadStates: [{ anchorId: "msg_behind_cursor", threadId: "stream_thread", replyCount: 3, threadSummary: null }],
    })
  })
})
