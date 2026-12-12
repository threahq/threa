import { describe, expect, it, spyOn, afterEach } from "bun:test"
import type { Request, Response } from "express"
import { createWorkspaceHandlers } from "./handlers"
import { SyncLogRepository } from "../sync"
import { BotRepository } from "../public-api"
import { AgentSessionRepository } from "../agents"
import { ActorCopyRepository } from "./actor-copy-repository"
import { CustomEmojiRepository } from "../emoji"
import { StreamConnectionRepository } from "../stream-connections"
import { BotRuntimeInstanceRepository } from "../bot-runtimes"

function makeStreamService(archivedStreams: unknown[]) {
  return {
    listWithPreviews: async () => [],
    withAgentBotIds: async (_workspaceId: string, streams: unknown[]) => streams,
    listDmPeers: async () => [],
    resolveDmDisplayNames: async (
      _workspaceId: string,
      streams: Array<{ type?: string; displayName?: string | null }>
    ) => streams.map((s) => (s.type === "dm" ? { ...s, displayName: "Peer Name" } : s)),
    getMembershipsBatch: async () => [],
    getEffectiveReadState: async (_workspaceId: string, _userId: string, streamIds: string[]) =>
      new Map(streamIds.map((streamId) => [streamId, { streamId, lastReadEventId: null, lastReadAt: null }])),
    getUnreadCounts: async () => new Map(),
    getReadOverlayForMember: async () => new Map(),
    getSequencesByEventIds: async () => new Map(),
    listArchivedStreams: async () => archivedStreams,
    listInboxHeldStreamIds: async () => [],
    getInboxArrivedAt: async () => ({}),
    listMutedStreamIds: async () => [],
  }
}

function makeDeps(
  archivedStreams: unknown[],
  analytics: { posthogToken: string; posthogHost: string } | null = null,
  onboardingStreamId: string | null = null
) {
  const streamService = makeStreamService(archivedStreams)
  return {
    workspaceService: {
      getWorkspaceById: async () => ({ id: "ws_1", name: "WS" }),
      getUsers: async () => [],
      getPersonasForWorkspace: async () => [],
      getEmojiWeights: async () => ({}),
    },
    streamService,
    userPreferencesService: { getPreferences: async () => ({}) },
    workspaceSettingsService: { getSettings: async () => ({}) },
    featureFlagService: { getFlagLayers: async () => ({ workspace: {}, user: {} }) },
    platformAdminService: { hasAccess: async () => false },
    sidebarConfigService: { getConfig: async () => ({}) },
    boardViewService: { list: async () => [] },
    invitationService: { listInvitations: async () => [] },
    workspaceIntegrationService: { getAvailableToolCategories: async () => [] },
    commandAvailabilityService: { listWorkspaceCommands: () => [] },
    avatarService: {},
    labelService: { listForActor: async () => [] },
    labelAssignmentService: { listForViewer: async () => [] },
    onboardingService: { findMeetAriadneStreamId: async () => onboardingStreamId },
    workosOrgService: {},
    pool: {} as import("pg").Pool,
    analytics,
  } as unknown as Parameters<typeof createWorkspaceHandlers>[0]
}

function makeReqRes() {
  const req = {
    user: { id: "usr_1", workosUserId: "wos_1", role: "member" },
    authUser: { permissions: [] },
    workspaceId: "ws_1",
  } as unknown as Request

  let jsonBody: any
  const res = {
    locals: {},
    type: () => res,
    send: (body: string) => {
      jsonBody = JSON.parse(body)
      return res
    },
    status: () => res,
  } as unknown as Response

  return { req, res, getJson: () => jsonBody }
}

describe("workspace bootstrap handler", () => {
  afterEach(() => {})

  it("includes archived roots from the service in the bootstrap payload", async () => {
    spyOn(SyncLogRepository, "getHeadAndRetainedFrom").mockResolvedValue({
      head: 0n,
      retainedFrom: 0n,
    } as never)
    spyOn(BotRepository, "listVisibleTo").mockResolvedValue([] as never)
    spyOn(ActorCopyRepository, "listByWorkspace").mockResolvedValue([])
    spyOn(AgentSessionRepository, "listRunningByWorkspace").mockResolvedValue([] as never)
    spyOn(CustomEmojiRepository, "list").mockResolvedValue([])
    spyOn(StreamConnectionRepository, "listOtherWorkspaces").mockResolvedValue([])
    spyOn(BotRuntimeInstanceRepository, "listLatestOnlineWithCapabilitiesForOwner").mockResolvedValue([])

    const archivedAt = new Date()
    const archivedChannel = { id: "stream_arch", workspaceId: "ws_1", type: "channel", archivedAt }
    const archivedDm = { id: "stream_dm", workspaceId: "ws_1", type: "dm", displayName: null, archivedAt }
    const handlers = createWorkspaceHandlers(makeDeps([archivedChannel, archivedDm]))
    const { req, res, getJson } = makeReqRes()

    await handlers.bootstrap(req, res)

    expect(getJson().data.archivedStreams).toEqual([
      { ...archivedChannel, archivedAt: archivedAt.toISOString() },
      { ...archivedDm, archivedAt: archivedAt.toISOString(), displayName: "Peer Name" },
    ])
    expect(getJson().data.streams).toEqual([])
  })

  it("derives unread, watermark sequences, and the streamReadState map from the effective frontier", async () => {
    spyOn(SyncLogRepository, "getHeadAndRetainedFrom").mockResolvedValue({ head: 0n, retainedFrom: 0n } as never)
    spyOn(BotRepository, "listVisibleTo").mockResolvedValue([] as never)
    spyOn(ActorCopyRepository, "listByWorkspace").mockResolvedValue([])
    spyOn(AgentSessionRepository, "listRunningByWorkspace").mockResolvedValue([] as never)
    spyOn(CustomEmojiRepository, "list").mockResolvedValue([])
    spyOn(StreamConnectionRepository, "listOtherWorkspaces").mockResolvedValue([])
    spyOn(BotRuntimeInstanceRepository, "listLatestOnlineWithCapabilitiesForOwner").mockResolvedValue([])

    const deps = makeDeps([])
    const streamService = (deps as any).streamService
    const memberships = [
      {
        streamId: "stream_a",
        memberId: "usr_1",
        notificationLevel: null,
        joinedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        streamId: "stream_b",
        memberId: "usr_1",
        notificationLevel: null,
        joinedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        streamId: "stream_c",
        memberId: "usr_1",
        notificationLevel: null,
        joinedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]
    streamService.listWithPreviews = async () => memberships.map((m: any) => ({ id: m.streamId, type: "channel" }))
    streamService.getMembershipsBatch = async () => memberships
    streamService.getEffectiveReadState = async () =>
      new Map([
        ["stream_a", { streamId: "stream_a", lastReadEventId: null, lastReadAt: new Date("2026-02-01T00:00:00.000Z") }],
        [
          "stream_b",
          { streamId: "stream_b", lastReadEventId: "evt_rs_b", lastReadAt: new Date("2026-02-02T00:00:00.000Z") },
        ],
        [
          "stream_c",
          { streamId: "stream_c", lastReadEventId: "evt_m_c", lastReadAt: new Date("2026-01-03T00:00:00.000Z") },
        ],
      ])
    const unreadArgs: unknown[][] = []
    streamService.getUnreadCounts = async (...args: unknown[]) => {
      unreadArgs.push(args)
      return new Map()
    }
    const sequenceWorkspaceIds: string[] = []
    streamService.getSequencesByEventIds = async (workspaceId: string, ids: string[]) => {
      sequenceWorkspaceIds.push(workspaceId)
      return new Map(ids.map((id) => [id, `seq_of_${id}`]))
    }

    const handlers = createWorkspaceHandlers(deps)
    const { req, res, getJson } = makeReqRes()
    await handlers.bootstrap(req, res)

    expect(unreadArgs[0]).toEqual([
      "ws_1",
      [
        { streamId: "stream_a", memberId: "usr_1", lastReadEventId: null },
        { streamId: "stream_b", memberId: "usr_1", lastReadEventId: "evt_rs_b" },
        { streamId: "stream_c", memberId: "usr_1", lastReadEventId: "evt_m_c" },
      ],
    ])
    expect(sequenceWorkspaceIds).toEqual(["ws_1"])

    expect(getJson().data.streamReadState).toEqual({
      stream_a: { lastReadEventId: null, lastReadSequence: null, lastReadAt: "2026-02-01T00:00:00.000Z" },
      stream_b: {
        lastReadEventId: "evt_rs_b",
        lastReadSequence: "seq_of_evt_rs_b",
        lastReadAt: "2026-02-02T00:00:00.000Z",
      },
      stream_c: {
        lastReadEventId: "evt_m_c",
        lastReadSequence: "seq_of_evt_m_c",
        lastReadAt: "2026-01-03T00:00:00.000Z",
      },
    })

    const serialized = getJson().data.streamMemberships
    expect(serialized.find((m: any) => m.streamId === "stream_b")).toEqual({
      streamId: "stream_b",
      memberId: "usr_1",
      notificationLevel: null,
      joinedAt: "2026-01-01T00:00:00.000Z",
    })
  })

  it("should read the sync head before any snapshot query when bootstrapping", async () => {
    let snapshotReads = 0
    let snapshotReadsWhenHeadResolved = -1
    spyOn(SyncLogRepository, "getHeadAndRetainedFrom").mockImplementation(async () => {
      await Promise.resolve()
      snapshotReadsWhenHeadResolved = snapshotReads
      return { head: 0n, retainedFrom: 0n }
    })
    spyOn(BotRepository, "listVisibleTo").mockResolvedValue([] as never)
    spyOn(ActorCopyRepository, "listByWorkspace").mockResolvedValue([])
    spyOn(AgentSessionRepository, "listRunningByWorkspace").mockResolvedValue([] as never)
    spyOn(CustomEmojiRepository, "list").mockResolvedValue([])
    spyOn(StreamConnectionRepository, "listOtherWorkspaces").mockResolvedValue([])
    spyOn(BotRuntimeInstanceRepository, "listLatestOnlineWithCapabilitiesForOwner").mockResolvedValue([])

    const deps = makeDeps([])
    ;(deps as any).workspaceService.getWorkspaceById = async () => {
      snapshotReads += 1
      return { id: "ws_1", name: "WS" }
    }
    const handlers = createWorkspaceHandlers(deps)
    const { req, res } = makeReqRes()

    await handlers.bootstrap(req, res)

    expect(snapshotReadsWhenHeadResolved).toBe(0)
  })

  it("should emit empty viewerPermissions and no invitations when the JWT permission claim is an empty array", async () => {
    spyOn(SyncLogRepository, "getHeadAndRetainedFrom").mockResolvedValue({ head: 0n, retainedFrom: 0n } as never)
    spyOn(BotRepository, "listVisibleTo").mockResolvedValue([] as never)
    spyOn(ActorCopyRepository, "listByWorkspace").mockResolvedValue([])
    spyOn(AgentSessionRepository, "listRunningByWorkspace").mockResolvedValue([] as never)
    spyOn(CustomEmojiRepository, "list").mockResolvedValue([])
    spyOn(StreamConnectionRepository, "listOtherWorkspaces").mockResolvedValue([])
    spyOn(BotRuntimeInstanceRepository, "listLatestOnlineWithCapabilitiesForOwner").mockResolvedValue([])

    const handlers = createWorkspaceHandlers(makeDeps([]))
    const { req, res, getJson } = makeReqRes()
    ;(req as any).user.role = "owner"
    ;(req as any).authUser.permissions = []

    await handlers.bootstrap(req, res)

    expect({
      viewerPermissions: getJson().data.viewerPermissions,
      invitations: getJson().data.invitations,
    }).toEqual({ viewerPermissions: [], invitations: undefined })
  })

  it("emits the viewer's feature-flag layers, not a resolved map", async () => {
    spyOn(SyncLogRepository, "getHeadAndRetainedFrom").mockResolvedValue({ head: 0n, retainedFrom: 0n } as never)
    spyOn(BotRepository, "listVisibleTo").mockResolvedValue([] as never)
    spyOn(ActorCopyRepository, "listByWorkspace").mockResolvedValue([])
    spyOn(AgentSessionRepository, "listRunningByWorkspace").mockResolvedValue([] as never)
    spyOn(CustomEmojiRepository, "list").mockResolvedValue([])
    spyOn(StreamConnectionRepository, "listOtherWorkspaces").mockResolvedValue([])
    spyOn(BotRuntimeInstanceRepository, "listLatestOnlineWithCapabilitiesForOwner").mockResolvedValue([])

    const deps = makeDeps([])
    ;(deps as any).featureFlagService.getFlagLayers = async () => ({
      workspace: { calls: "off" },
      user: { newComposer: "on" },
    })
    const handlers = createWorkspaceHandlers(deps)
    const { req, res, getJson } = makeReqRes()

    await handlers.bootstrap(req, res)

    expect(getJson().data.featureFlags).toEqual({ workspace: { calls: "off" }, user: { newComposer: "on" } })
  })
})
