import { describe, test, expect, spyOn, afterEach, beforeAll, afterAll, mock } from "bun:test"
import type { Pool } from "pg"
import { LinkPreviewService } from "./service"
import { LinkPreviewRepository, type LinkPreview } from "./repository"
import { MessageRepository } from "../messaging"
import { UserRepository } from "../workspaces"
import { ConversationRepository, type Conversation, type MemoExplorerService } from "@threahq/memory"
import { SearchRepository } from "../search"
import type { StreamService } from "../streams"
import type { DelegationService } from "../delegations"

/** The exact shape `tryAccess` resolves to, so a drift in the contract breaks here. */
type AccessibleStream = NonNullable<Awaited<ReturnType<StreamService["tryAccess"]>>>

const WORKSPACE_ID = "ws_self"
const VIEWER_ID = "user_viewer"

function makePreview(overrides: Partial<LinkPreview>): LinkPreview {
  return {
    id: "lp_1",
    workspaceId: WORKSPACE_ID,
    url: "https://app.threa.io/w/ws_self/s/stream_1",
    normalizedUrl: "https://app.threa.io/w/ws_self/s/stream_1",
    title: null,
    description: null,
    imageUrl: null,
    faviconUrl: null,
    siteName: null,
    contentType: "stream_link",
    status: "completed",
    previewType: null,
    previewData: null,
    targetWorkspaceId: WORKSPACE_ID,
    targetStreamId: "stream_1",
    targetMessageId: null,
    targetMemoId: null,
    targetConversationId: null,
    targetDelegationId: null,
    fetchedAt: null,
    refreshVersion: 0,
    refreshEtag: null,
    expiresAt: null,
    createdAt: new Date(),
    ...overrides,
  }
}

function makeStream(overrides: Partial<AccessibleStream> = {}): AccessibleStream {
  return {
    id: "stream_1",
    workspaceId: WORKSPACE_ID,
    type: "channel",
    displayName: null,
    slug: "design",
    description: null,
    visibility: "public",
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_owner",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    archivedAt: null,
    ...overrides,
  } as AccessibleStream
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conv_1",
    streamId: "stream_1",
    workspaceId: WORKSPACE_ID,
    messageIds: ["msg_1", "msg_2", "msg_3"],
    participantIds: ["user_a", "user_b"],
    secondaryMessageIds: [],
    topicSummary: "Auth redesign",
    summary: "Deciding how auth flows through the router.",
    completenessScore: 3,
    confidence: 0.8,
    status: "active",
    parentConversationId: null,
    lastActivityAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

function makeService(
  streamService: Partial<StreamService>,
  memoExplorerService: Partial<MemoExplorerService>,
  delegationService: Partial<DelegationService> = {}
) {
  return new LinkPreviewService({
    pool: {} as Pool,
    streamService: streamService as StreamService,
    memoExplorerService: memoExplorerService as MemoExplorerService,
    delegationService: delegationService as DelegationService,
  })
}

afterEach(() => {
  mock.restore()
})

describe("LinkPreviewService.resolveInAppLink", () => {
  test("returns cross_workspace for a stream link in another workspace without inspecting it", async () => {
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(
      makePreview({ contentType: "stream_link", targetWorkspaceId: "ws_other" })
    )
    const tryAccess = spyOn({ tryAccess: async () => null }, "tryAccess")
    const service = makeService({ tryAccess: tryAccess as never }, {})

    const result = await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")

    expect(result).toEqual({ kind: "stream", accessTier: "cross_workspace" })
    expect(tryAccess).not.toHaveBeenCalled()
  })

  test("returns private when the viewer cannot access the target stream", async () => {
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(makePreview({ contentType: "stream_link" }))
    const service = makeService({ tryAccess: async () => null }, {})

    const result = await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")

    expect(result).toEqual({ kind: "stream", accessTier: "private" })
  })

  test("returns full memo data gated by accessible streams", async () => {
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(
      makePreview({ contentType: "memo_link", targetStreamId: null, targetMemoId: "memo_1" })
    )
    spyOn(SearchRepository, "getAccessibleStreamsWithMembers").mockResolvedValue(["stream_1"])
    const getById = spyOn(
      {
        getById: async () => ({
          memo: { title: "How auth works", abstract: "Auth flows through the router.", knowledgeType: "decision" },
          sourceStream: { id: "stream_1", type: "channel", name: "eng" },
        }),
      },
      "getById"
    )
    const service = makeService({}, { getById: getById as never })

    const result = await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")

    expect(result).toEqual({
      kind: "memo",
      accessTier: "full",
      title: "How auth works",
      abstract: "Auth flows through the router.",
      knowledgeType: "decision",
      sourceStreamName: "eng",
    })
  })

  test("returns private when the viewer cannot access the conversation's anchor stream", async () => {
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(
      makePreview({ contentType: "conversation_link", targetStreamId: null, targetConversationId: "conv_1" })
    )
    spyOn(ConversationRepository, "findById").mockResolvedValue(makeConversation())
    const service = makeService({ tryAccess: async () => null }, {})

    expect(await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")).toEqual({
      kind: "conversation",
      accessTier: "private",
    })
  })

  test("never returns historical plaintext streamName for an E2E conversation link", async () => {
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(
      makePreview({ contentType: "conversation_link", targetStreamId: null, targetConversationId: "conv_1" })
    )
    spyOn(ConversationRepository, "findById").mockResolvedValue(makeConversation())
    const service = makeService(
      {
        tryAccess: async () =>
          makeStream({
            type: "scratchpad",
            e2eEnabled: true,
            displayName: "Historical private title",
            slug: "historical-private-title",
          }),
      },
      {}
    )

    const result = await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")

    expect(result).toEqual({
      kind: "conversation",
      accessTier: "full",
      streamId: "stream_1",
      topicSummary: undefined,
      summary: "Deciding how auth flows through the router.",
      status: "active",
      messageCount: 3,
      participantIds: ["user_a", "user_b"],
      streamName: undefined,
      streamType: "scratchpad",
    })
  })

  test("strips markdown before truncating so a link cut at the boundary never leaks literal syntax", async () => {
    // A link whose markdown spans the snippet cut: a raw slice would drop the
    // closing `](url)` and ship the literal "[label…". Stripping first leaves
    // clean text to truncate, so no bracket or url leaks to the card.
    const label = "Kristoffer Östlund"
    const longContent = `[${label}](https://app.threa.io/w/ws_self/s/stream_1?m=msg_2) ${"x".repeat(300)}`
    spyOn(LinkPreviewRepository, "findById").mockResolvedValue(
      makePreview({
        contentType: "message_link",
        targetMessageId: "msg_1",
        url: "https://app.threa.io/w/ws_self/s/stream_1?m=msg_1",
      })
    )
    spyOn(MessageRepository, "findById").mockResolvedValue({
      id: "msg_1",
      streamId: "stream_1",
      authorType: "user",
      authorId: "user_author",
      contentMarkdown: longContent,
      deletedAt: null,
    } as never)
    spyOn(UserRepository, "findById").mockResolvedValue({ name: "Author", avatarUrl: null } as never)
    const service = makeService({ tryAccess: async () => makeStream({ slug: "general" }) }, {})

    const result = await service.resolveInAppLink(WORKSPACE_ID, VIEWER_ID, "lp_1")

    const preview = (result as { contentPreview?: string }).contentPreview ?? ""
    expect(preview.startsWith(`${label} `)).toBe(true)
    expect(preview).not.toContain("](")
    expect(preview).not.toContain("https://")
    // Truncated to the 200-char cap plus the single ellipsis, not the full tail.
    expect(preview.length).toBeLessThanOrEqual(201)
  })
})

describe("LinkPreviewService.getPreviewsForMessages", () => {
  test("bakes per-viewer in-app data onto in-app previews but not web previews", async () => {
    const messagePreview = makePreview({
      id: "lp_inapp",
      contentType: "message_link",
      targetStreamId: "stream_1",
      targetMessageId: "msg_target",
      url: "https://app.threa.io/w/ws_self/s/stream_1?m=msg_target",
    })
    const webPreview = makePreview({
      id: "lp_web",
      contentType: "website",
      targetWorkspaceId: null,
      targetStreamId: null,
      url: "https://example.com/blog",
    })
    spyOn(LinkPreviewRepository, "findByMessageIds").mockResolvedValue(
      new Map([["msg_1", [messagePreview, webPreview]]]) as never
    )
    spyOn(MessageRepository, "findById").mockResolvedValue({
      id: "msg_target",
      streamId: "stream_1",
      authorType: "user",
      authorId: "user_author",
      contentMarkdown: "Hello there",
      deletedAt: null,
    } as never)
    spyOn(UserRepository, "findById").mockResolvedValue({ name: "Author", avatarUrl: null } as never)
    const service = makeService({ tryAccess: async () => makeStream({ slug: "general" }) }, {})

    const result = await service.getPreviewsForMessages(WORKSPACE_ID, VIEWER_ID, ["msg_1"])

    const previews = result.get("msg_1")!
    expect(previews.find((p) => p.id === "lp_inapp")!.inAppData).toMatchObject({
      kind: "message",
      accessTier: "full",
      authorName: "Author",
      contentPreview: "Hello there",
      streamType: "channel",
    })
    // A plain web preview carries no in-app resolve.
    expect(previews.find((p) => p.id === "lp_web")!.inAppData).toBeUndefined()
  })

  test("bakes the per-viewer private tier when the viewer cannot access the target", async () => {
    spyOn(LinkPreviewRepository, "findByMessageIds").mockResolvedValue(
      new Map([
        ["msg_1", [makePreview({ id: "lp_inapp", contentType: "stream_link", targetStreamId: "stream_secret" })]],
      ]) as never
    )
    const service = makeService({ tryAccess: async () => null }, {})

    const result = await service.getPreviewsForMessages(WORKSPACE_ID, VIEWER_ID, ["msg_1"])

    expect(result.get("msg_1")![0].inAppData).toEqual({ kind: "stream", accessTier: "private" })
  })

  test("a single resolve failure leaves that preview unbaked without failing the page", async () => {
    spyOn(LinkPreviewRepository, "findByMessageIds").mockResolvedValue(
      new Map([
        [
          "msg_1",
          [
            makePreview({ id: "lp_ok", contentType: "stream_link", targetStreamId: "stream_ok" }),
            makePreview({ id: "lp_bad", contentType: "stream_link", targetStreamId: "stream_err" }),
          ],
        ],
      ]) as never
    )
    const service = makeService(
      {
        tryAccess: (async (streamId: string) => {
          if (streamId === "stream_err") throw new Error("boom")
          return makeStream({ id: "stream_ok", slug: "general" })
        }) as never,
      },
      {}
    )

    const previews = (await service.getPreviewsForMessages(WORKSPACE_ID, VIEWER_ID, ["msg_1"])).get("msg_1")!

    expect(previews.find((p) => p.id === "lp_ok")!.inAppData).toMatchObject({ kind: "stream", accessTier: "full" })
    expect(previews.find((p) => p.id === "lp_bad")!.inAppData).toBeUndefined()
  })
})

describe("LinkPreviewService.resolveInAppLinkByUrl", () => {
  const previousOrigins = process.env.CORS_ALLOWED_ORIGINS
  beforeAll(() => {
    process.env.CORS_ALLOWED_ORIGINS = "https://app.threa.io"
  })
  afterAll(() => {
    if (previousOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS
    else process.env.CORS_ALLOWED_ORIGINS = previousOrigins
  })

  test("resolves full stream data straight from a stream URL, no preview row read", async () => {
    const findById = spyOn(LinkPreviewRepository, "findById")
    const service = makeService(
      { tryAccess: async () => makeStream({ slug: "design", description: "Where design happens" }) },
      {}
    )

    const result = await service.resolveInAppLinkByUrl(
      WORKSPACE_ID,
      VIEWER_ID,
      "https://app.threa.io/w/ws_self/s/stream_1"
    )

    expect(result).toEqual({
      kind: "stream",
      accessTier: "full",
      streamName: "design",
      streamType: "channel",
      visibility: "public",
      description: "Where design happens",
    })
    expect(findById).not.toHaveBeenCalled()
  })
})

describe("LinkPreviewService — delegation link resolution", () => {
  const previousOrigins = process.env.CORS_ALLOWED_ORIGINS
  beforeAll(() => {
    process.env.CORS_ALLOWED_ORIGINS = "https://app.threa.io"
  })
  afterAll(() => {
    if (previousOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS
    else process.env.CORS_ALLOWED_ORIGINS = previousOrigins
  })

  const SELF_URL = "https://app.threa.io/w/ws_self/delegations/dlg_1"

  function makeDelegationWithEvent(overrides: Record<string, unknown> = {}) {
    return {
      id: "dlg_1",
      streamId: "stream_1",
      title: "Add rate limiting",
      status: "claimed",
      claimedByLabel: "Kris's MacBook / Claude Code",
      createdEventId: "event_1",
      ...overrides,
    } as never
  }

  test("returns private when the viewer cannot access the delegation's stream", async () => {
    const service = makeService(
      { tryAccess: async () => null },
      {},
      { getByIdWithEvent: async () => makeDelegationWithEvent() }
    )

    expect(await service.resolveInAppLinkByUrl(WORKSPACE_ID, VIEWER_ID, SELF_URL)).toEqual({
      kind: "delegation",
      accessTier: "private",
    })
  })

  test("returns full delegation metadata when the viewer has access", async () => {
    const service = makeService(
      { tryAccess: async () => makeStream({ id: "stream_1", slug: "eng" }) },
      {},
      { getByIdWithEvent: async () => makeDelegationWithEvent({ status: "running" }) }
    )

    const result = await service.resolveInAppLinkByUrl(WORKSPACE_ID, VIEWER_ID, SELF_URL)

    expect(result).toEqual({
      kind: "delegation",
      accessTier: "full",
      delegationId: "dlg_1",
      title: "Add rate limiting",
      status: "running",
      claimedByLabel: "Kris's MacBook / Claude Code",
      streamId: "stream_1",
      streamType: "channel",
      createdEventId: "event_1",
    })
  })
})
