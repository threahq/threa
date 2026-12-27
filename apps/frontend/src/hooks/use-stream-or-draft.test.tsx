import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, act, waitFor } from "@testing-library/react"
import { createElement, startTransition, use, useState, type ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ServicesProvider, type MessageService, type StreamService } from "@/contexts"
import { PendingMessagesProvider, useOptimisticEvents } from "@/contexts/pending-messages-context"
import { clearAllCachedData, db, type CachedDraft } from "@/db"
import { AuthContext } from "@/auth/context"
import { streamKeys } from "./use-streams"
import * as sealSendModule from "@/lib/crypto/seal-send"
import { seedWorkspaceCache } from "@/stores/workspace-store"
import { SyncEngineContext } from "@/sync/sync-engine"
import { workspaceKeys } from "./use-workspaces"
import { useStreamOrDraft } from "./use-stream-or-draft"
import * as e2eSession from "@/stores/e2e-session-store"
import * as streamKeyCache from "@/lib/crypto/stream-key-cache"
import * as messageEnvelope from "@/lib/crypto/message-envelope"
import { clearStreamNameCache, getCachedStreamName, streamNameCacheKey } from "@/lib/crypto/stream-name-cache"
import { emitDraftPromoted } from "@/lib/draft-promotions"
import { seedWorkspaceUser } from "@/test/workspace-rows"
import type { JSONContent } from "@threahq/types"
import { deleteDraftScratchpadFromCache, useDraftScratchpadsFromStore } from "@/stores/draft-store"
import { readStagedDraft, stageDraftContent } from "@/lib/drafts/draft-staging"

function createWrapper(
  queryClient: QueryClient,
  options?: {
    streamService?: Partial<StreamService>
    messageService?: Partial<MessageService>
    syncEngine?: { subscribeStream: ReturnType<typeof vi.fn> }
  }
) {
  const streamService = options?.streamService ?? ({} as Partial<StreamService>)
  const messageService = options?.messageService ?? ({} as Partial<MessageService>)
  const syncEngine = options?.syncEngine ?? { subscribeStream: vi.fn() }

  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      MemoryRouter,
      undefined,
      createElement(
        SyncEngineContext.Provider,
        { value: syncEngine as never },
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ServicesProvider, {
            services: {
              streams: streamService as StreamService,
              messages: messageService as MessageService,
            },
            children: createElement(
              AuthContext.Provider,
              {
                value: {
                  user: { id: "workos_1", email: "kris@example.com", name: "Kris" },
                  activeWorkosUserId: "workos_1",
                  loading: false,
                  error: null,
                  login: vi.fn(),
                  logout: vi.fn(),
                  activateAccount: vi.fn(),
                  refetch: vi.fn(),
                },
              },
              createElement(PendingMessagesProvider, undefined, children)
            ),
          })
        )
      )
    )
  }
}

async function seedWorkspaceCacheAndIdb(
  workspaceId: string,
  seed: Parameters<typeof seedWorkspaceCache>[1]
): Promise<void> {
  seedWorkspaceCache(workspaceId, seed)
  await db.workspaceUsers.bulkPut(seed.users)
  if (seed.dmPeers.length > 0) await db.dmPeers.bulkPut(seed.dmPeers)
}

describe("useStreamOrDraft real stream send", () => {
  beforeEach(async () => {
    await clearAllCachedData()
    await db.pendingMessages.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function mountRealStreamSend(
    streamOverrides: {
      e2eEnabled?: boolean
      type?: "channel" | "thread"
      parentStreamId?: string | null
      rootStreamId?: string | null
    } = {},
    idbRowOverrides?: { originWorkspaceId?: string }
  ) {
    const createdAt = "2026-03-31T10:00:00Z"
    const stream = {
      id: "stream_socket_seen",
      workspaceId: "ws_1",
      type: "channel" as const,
      displayName: "Engineering",
      slug: "engineering",
      description: null,
      visibility: "public" as const,
      parentStreamId: null,
      parentMessageId: null,
      rootStreamId: null,
      companionMode: "off" as const,
      companionPersonaId: null,
      createdBy: "member_1",
      createdAt,
      updatedAt: createdAt,
      archivedAt: null,
      lastMessagePreview: null,
      ...streamOverrides,
    }

    await seedWorkspaceCacheAndIdb("ws_1", {
      workspace: {
        id: "ws_1",
        name: "Workspace",
        slug: "workspace",
        createdAt,
        updatedAt: createdAt,
        _cachedAt: Date.now(),
      },
      users: [
        {
          id: "member_1",
          workspaceId: "ws_1",
          workosUserId: "workos_1",
          email: "kris@example.com",
          role: "owner",
          slug: "kris",
          name: "Kris",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en",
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
          joinedAt: createdAt,
          _cachedAt: Date.now(),
        },
      ],
      streams: [{ ...stream, _cachedAt: Date.now() }],
      memberships: [
        {
          id: "ws_1:stream_socket_seen",
          workspaceId: "ws_1",
          streamId: "stream_socket_seen",
          memberId: "member_1",
          notificationLevel: null,
          joinedAt: createdAt,
          _cachedAt: Date.now(),
        },
      ],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      },
      userPreferences: {
        id: "ws_1",
        workspaceId: "ws_1",
        userId: "member_1",
        theme: "system",
        sendMode: "enter",
        _cachedAt: Date.now(),
      },
      metadata: {
        id: "ws_1",
        workspaceId: "ws_1",
        emojis: [],
        emojiWeights: {},
        commands: [],
        _cachedAt: Date.now(),
      },
    })

    if (idbRowOverrides) await db.streams.put({ ...stream, ...idbRowOverrides, _cachedAt: Date.now() })

    const queryClient = new QueryClient()
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_socket_seen"), {
      stream,
      events: [],
      members: [],
      botMemberIds: [],
      membership: null,
      latestSequence: "0",
    })

    const { result } = renderHook(
      () => ({
        ...useStreamOrDraft("ws_1", "stream_socket_seen"),
        published: useOptimisticEvents("stream_socket_seen"),
      }),
      { wrapper: createWrapper(queryClient) }
    )

    await waitFor(() => {
      expect(result.current.stream?.id).toBe("stream_socket_seen")
      expect(result.current.currentUserId).toBe("member_1")
    })

    return { result, queryClient }
  }

  it("queues the optimistic event in IndexedDB without mutating an empty bootstrap window", async () => {
    const { result, queryClient } = await mountRealStreamSend()

    await act(async () => {
      await result.current.sendMessage({
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
        },
      })
    })

    const bootstrap = queryClient.getQueryData<{
      events: Array<{ id: string; sequence: string }>
    }>(streamKeys.bootstrap("ws_1", "stream_socket_seen"))
    expect(bootstrap?.events).toEqual([])

    const pendingMessages = await db.pendingMessages.toArray()
    expect(pendingMessages).toHaveLength(1)
    expect(pendingMessages[0]).toMatchObject({
      workspaceId: "ws_1",
      streamId: "stream_socket_seen",
      content: "hello",
    })

    const queuedEvents = await db.events.toArray()
    expect(queuedEvents).toHaveLength(1)
    expect(queuedEvents[0]).toMatchObject({
      streamId: "stream_socket_seen",
      actorId: "member_1",
      eventType: "message_created",
      _status: "pending",
    })
  })

  it("shows the sent row while its durable write is still in flight, and takes it back if the write fails", async () => {
    const { result } = await mountRealStreamSend()

    vi.spyOn(db.pendingMessages, "add").mockRejectedValue(new Error("quota"))

    let sending: Promise<unknown> = Promise.resolve()
    act(() => {
      sending = result.current.sendMessage({
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "eager" }] }] },
      })
    })

    expect(result.current.published).toMatchObject([
      { streamId: "stream_socket_seen", actorId: "member_1", eventType: "message_created", _status: "pending" },
    ])

    await act(async () => {
      await expect(sending).rejects.toThrow("quota")
    })
    expect(result.current.published).toEqual([])
  })

  it("shows an encrypted send while it is being sealed and carries the sealed attachment refs once it is", async () => {
    let finishSeal: (sealed: sealSendModule.SealOutgoingMessageResult) => void = () => {}
    vi.spyOn(sealSendModule, "sealOutgoingMessage").mockReturnValue(
      new Promise((resolve) => {
        finishSeal = resolve
      })
    )
    const { result } = await mountRealStreamSend({ e2eEnabled: true })

    let sending: Promise<unknown> = Promise.resolve()
    act(() => {
      sending = result.current.sendMessage({ contentJson: { type: "doc", content: [{ type: "paragraph" }] } })
    })
    expect(result.current.published).toMatchObject([{ streamId: "stream_socket_seen", _status: "pending" }])

    const attachmentRefs = [{ id: "attach_1" }]
    await act(async () => {
      finishSeal({ attachmentRefs, e2eFields: {} } as unknown as sealSendModule.SealOutgoingMessageResult)
      await sending
    })

    expect(result.current.published).toMatchObject([{ payload: { attachmentRefs } }])
  })

  it("should seal a thread send against its root scratchpad's key when the thread is encrypted", async () => {
    const seal = vi
      .spyOn(sealSendModule, "sealOutgoingMessage")
      .mockResolvedValue({ e2eFields: {} } as unknown as sealSendModule.SealOutgoingMessageResult)
    const { result } = await mountRealStreamSend({
      e2eEnabled: true,
      type: "thread",
      parentStreamId: "stream_root_pad",
      rootStreamId: "stream_root_pad",
    })

    await act(async () => {
      await result.current.sendMessage({ contentJson: { type: "doc", content: [{ type: "paragraph" }] } })
    })

    expect(seal.mock.calls.map(([input]) => input.streamId)).toEqual(["stream_root_pad"])
  })

  it("takes an encrypted send back when sealing fails", async () => {
    vi.spyOn(sealSendModule, "sealOutgoingMessage").mockRejectedValue(new Error("locked"))
    const { result } = await mountRealStreamSend({ e2eEnabled: true })

    await act(async () => {
      await expect(
        result.current.sendMessage({ contentJson: { type: "doc", content: [{ type: "paragraph" }] } })
      ).rejects.toThrow("locked")
    })

    expect(result.current.published).toEqual([])
  })
})

async function mountScratchpadDraftSend(suffix: string) {
  await db.workspaceUsers.put({
    id: `member_${suffix}`,
    workspaceId: `ws_${suffix}`,
    workosUserId: "workos_1",
    email: "kris@example.com",
    role: "owner",
    slug: "kris",
    name: "Kris",
    joinedAt: "2026-08-14T06:00:00Z",
    _cachedAt: Date.now(),
  } as never)
  await db.draftScratchpads.put({
    id: `draft_${suffix}`,
    workspaceId: `ws_${suffix}`,
    displayName: null,
    companionMode: "on",
    createdAt: Date.now(),
  })

  const rendered = renderHook(() => useStreamOrDraft(`ws_${suffix}`, `draft_${suffix}`), {
    wrapper: createWrapper(new QueryClient()),
  })
  await waitFor(() => expect(rendered.result.current.currentUserId).toBe(`member_${suffix}`))
  return rendered
}

describe("useStreamOrDraft scratchpad draft send", () => {
  beforeEach(async () => {
    await clearAllCachedData()
    await db.pendingMessages.clear()
    await db.events.clear()
    await db.draftScratchpads.clear()
  })

  it("routes a follow-up queued during materialization into the promoted stream", async () => {
    const { result } = await mountScratchpadDraftSend("promotion")
    await waitFor(() => expect(result.current.stream?.id).toBe("draft_promotion"))

    await act(async () => {
      await result.current.sendMessage({
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "first" }] }],
        },
      })
    })

    let followUp!: Promise<{ navigateTo?: string; replace?: boolean }>
    act(() => {
      followUp = result.current.sendMessage({
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "follow-up" }] }],
        },
      })
    })
    await waitFor(async () => {
      expect(
        (await db.pendingMessages.toArray()).filter((message) => message.draftId === "draft_promotion")
      ).toHaveLength(1)
    })

    emitDraftPromoted({
      draftId: "draft_promotion",
      realStreamId: "stream_promoted",
      workspaceId: "ws_promotion",
    })
    await act(async () => {
      await followUp
    })

    const messages = await db.pendingMessages.toArray()
    const routingByContent = Object.fromEntries(
      messages.map(({ content, streamId, streamCreation }) => [content, { streamId, streamCreation }])
    )
    expect(routingByContent).toEqual({
      first: {
        streamId: "draft_promotion",
        streamCreation: expect.objectContaining({ type: "scratchpad" }),
      },
      "follow-up": { streamId: "stream_promoted", streamCreation: undefined },
    })
  })

  it("should keep showing a promoted draft that is deleted while the switch to its stream is still rendering", async () => {
    await db.draftScratchpads.add({
      id: "draft_handoff",
      workspaceId: "ws_handoff",
      displayName: "Plans",
      companionMode: "on",
      createdAt: 1,
    })
    const switchStillRendering = new Promise<never>(() => {})
    const { result } = renderHook(
      () => {
        const [streamId, setStreamId] = useState("draft_handoff")
        const { stream } = useStreamOrDraft("ws_handoff", streamId)
        const storedDrafts = useDraftScratchpadsFromStore("ws_handoff")
        if (streamId === "stream_handoff") use(switchStillRendering)
        return { stream, storedDrafts, setStreamId }
      },
      { wrapper: createWrapper(new QueryClient()) }
    )
    await waitFor(() => expect(result.current.stream?.displayName).toBe("Plans"))

    await act(async () => {
      emitDraftPromoted({ draftId: "draft_handoff", realStreamId: "stream_handoff", workspaceId: "ws_handoff" })
      startTransition(() => result.current.setStreamId("stream_handoff"))
    })
    await act(async () => {
      await db.draftScratchpads.delete("draft_handoff")
      deleteDraftScratchpadFromCache("ws_handoff", "draft_handoff")
    })
    await waitFor(() => expect(result.current.storedDrafts).toEqual([]))

    expect(result.current.stream).toMatchObject({ id: "draft_handoff", displayName: "Plans" })
  })

  it("should queue a draft's promotion with its picked bot and the companion off", async () => {
    const { result } = await mountScratchpadDraftSend("bot")
    await db.draftScratchpads.update("draft_bot", { agentBotId: "bot_mine" })
    await waitFor(() => expect(result.current.stream?.agentBotId).toBe("bot_mine"))

    await act(async () => {
      await result.current.sendMessage({
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] },
      })
    })

    const [queued] = await db.pendingMessages.toArray()
    expect(queued?.streamCreation).toMatchObject({ type: "scratchpad", companionMode: "off", agentBotId: "bot_mine" })
  })

  it("should queue its own promotion, not wait, when the draft's earlier promotion was refused", async () => {
    const { result } = await mountScratchpadDraftSend("refused")
    await db.pendingMessages.put({
      clientId: "temp_refused",
      workspaceId: "ws_refused",
      streamId: "draft_refused",
      draftId: "draft_refused",
      content: "first",
      contentFormat: "markdown",
      createdAt: 1,
      retryCount: 0,
      terminalFailure: true,
      streamCreation: { type: "scratchpad", companionMode: "off", agentBotId: "bot_gone" },
    })
    await db.draftScratchpads.update("draft_refused", { agentBotId: "bot_mine", companionMode: "off" })

    await act(async () => {
      await result.current.sendMessage({
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "again" }] }] },
      })
    })

    const again = (await db.pendingMessages.toArray()).find((message) => message.content === "again")
    expect({ streamId: again?.streamId, streamCreation: again?.streamCreation }).toEqual({
      streamId: "draft_refused",
      streamCreation: expect.objectContaining({ type: "scratchpad", agentBotId: "bot_mine" }),
    })
  })
})

describe("useStreamOrDraft draft DM send", () => {
  beforeEach(async () => {
    await clearAllCachedData()
  })

  it("refuses to send while the viewer's identity is unresolved instead of creating a membershipless DM", async () => {
    const createDm = vi.fn()
    const queryClient = new QueryClient()
    const { result } = renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(queryClient, { messageService: { createDm } }),
    })
    await waitFor(() => expect(result.current.stream?.id).toBe("draft_dm_member_2"))

    await expect(
      result.current.sendMessage({
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] },
      })
    ).rejects.toThrow("user identity not resolved")
    expect(createDm).not.toHaveBeenCalled()
  })

  it("persists the created DM to IndexedDB so the sidebar can switch from the virtual draft immediately", async () => {
    const createdAt = "2026-03-31T12:00:00Z"
    const queryClient = new QueryClient()
    const subscribeStream = vi.fn()
    const createDm = vi.fn().mockResolvedValue({
      id: "msg_dm_1",
      streamId: "stream_dm_1",
      sequence: "1",
      authorId: "member_1",
      authorType: "user",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
      },
      contentMarkdown: "hello",
      replyCount: 0,
      sentVia: null,
      reactions: {},
      metadata: {},
      editedAt: null,
      deletedAt: null,
      createdAt,
    })

    await seedWorkspaceCacheAndIdb("ws_1", {
      workspace: {
        id: "ws_1",
        name: "Workspace",
        slug: "workspace",
        createdAt,
        updatedAt: createdAt,
        _cachedAt: Date.now(),
      },
      users: [
        {
          id: "member_1",
          workspaceId: "ws_1",
          workosUserId: "workos_1",
          email: "kris@example.com",
          role: "owner",
          slug: "kris",
          name: "Kris",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en",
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
          joinedAt: createdAt,
          _cachedAt: Date.now(),
        },
        {
          id: "member_2",
          workspaceId: "ws_1",
          workosUserId: "workos_2",
          email: "invitee@example.com",
          role: "member",
          slug: "invitee",
          name: "Invitee",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en",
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
          joinedAt: createdAt,
          _cachedAt: Date.now(),
        },
      ],
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      },
      userPreferences: {
        id: "ws_1",
        workspaceId: "ws_1",
        userId: "member_1",
        theme: "system",
        sendMode: "enter",
        _cachedAt: Date.now(),
      },
      metadata: {
        id: "ws_1",
        workspaceId: "ws_1",
        emojis: [],
        emojiWeights: {},
        commands: [],
        _cachedAt: Date.now(),
      },
    })

    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      workspace: { id: "ws_1", name: "Workspace", slug: "workspace", createdAt, updatedAt: createdAt },
      users: [],
      streams: [],
      streamMemberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        mutedStreamIds: [],
      },
      userPreferences: null,
      metadata: null,
    })

    const { result } = renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(queryClient, {
        messageService: { createDm },
        syncEngine: { subscribeStream },
      }),
    })

    await waitFor(() => {
      expect(result.current).toMatchObject({
        stream: { id: "draft_dm_member_2", displayName: "Invitee" },
        currentUserId: "member_1",
      })
    })

    await act(async () => {
      const sendResult = await result.current.sendMessage({
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
        },
        confirmedPrivacyWarning: true,
      })

      expect(sendResult).toEqual({
        navigateTo: "/w/ws_1/s/stream_dm_1",
        replace: true,
      })
    })

    expect(createDm.mock.calls).toEqual([
      [
        "ws_1",
        "member_2",
        {
          dmUserId: "member_2",
          contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }] },
          attachmentIds: undefined,
          confirmedPrivacyWarning: true,
        },
      ],
    ])

    expect(await db.streams.get(["ws_1", "stream_dm_1"])).toMatchObject({
      id: "stream_dm_1",
      workspaceId: "ws_1",
      type: "dm",
      displayName: "Invitee",
      lastMessagePreview: {
        authorId: "member_1",
        authorType: "user",
        content: "hello",
        createdAt,
      },
    })
    expect(await db.streamMemberships.get("ws_1:stream_dm_1")).toMatchObject({
      workspaceId: "ws_1",
      streamId: "stream_dm_1",
      memberId: "member_1",
    })
    expect(await db.dmPeers.get("ws_1:stream_dm_1")).toMatchObject({
      workspaceId: "ws_1",
      streamId: "stream_dm_1",
      userId: "member_2",
    })
    expect(subscribeStream).toHaveBeenCalledWith("stream_dm_1")

    const bootstrap = queryClient.getQueryData<{
      streams: Array<{ id: string; displayName: string | null }>
      streamMemberships: Array<{ streamId: string }>
      dmPeers: Array<{ streamId: string; userId: string }>
    }>(workspaceKeys.bootstrap("ws_1"))

    expect(bootstrap?.streams).toContainEqual(expect.objectContaining({ id: "stream_dm_1", displayName: "Invitee" }))
    expect(bootstrap?.streamMemberships).toContainEqual(expect.objectContaining({ streamId: "stream_dm_1" }))
    expect(bootstrap?.dmPeers).toContainEqual(expect.objectContaining({ streamId: "stream_dm_1", userId: "member_2" }))
  })
})

describe("useStreamOrDraft scratchpad rename (top-bar editor path)", () => {
  const CREATED_AT = "2026-03-31T10:00:00Z"

  async function seedScratchpad(streamOverrides: Record<string, unknown>): Promise<string> {
    const streamId = "stream_pad_1"
    const stream = {
      id: streamId,
      workspaceId: "ws_1",
      type: "scratchpad" as const,
      displayName: null,
      slug: null,
      description: null,
      visibility: "private" as const,
      parentStreamId: null,
      parentMessageId: null,
      rootStreamId: null,
      companionMode: "on" as const,
      companionPersonaId: null,
      createdBy: "member_1",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      archivedAt: null,
      lastMessagePreview: null,
      _cachedAt: Date.now(),
      ...streamOverrides,
    }
    await seedWorkspaceCacheAndIdb("ws_1", {
      workspace: {
        id: "ws_1",
        name: "Workspace",
        slug: "workspace",
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        _cachedAt: Date.now(),
      },
      users: [
        {
          id: "member_1",
          workspaceId: "ws_1",
          workosUserId: "workos_1",
          email: "kris@example.com",
          role: "owner",
          slug: "kris",
          name: "Kris",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en",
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
          joinedAt: CREATED_AT,
          _cachedAt: Date.now(),
        },
      ],
      streams: [stream],
      memberships: [
        {
          id: `ws_1:${streamId}`,
          workspaceId: "ws_1",
          streamId,
          memberId: "member_1",
          notificationLevel: null,
          joinedAt: CREATED_AT,
          _cachedAt: Date.now(),
        },
      ],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      },
      userPreferences: {
        id: "ws_1",
        workspaceId: "ws_1",
        userId: "member_1",
        theme: "system",
        sendMode: "enter",
        _cachedAt: Date.now(),
      },
      metadata: { id: "ws_1", workspaceId: "ws_1", emojis: [], emojiWeights: {}, commands: [], _cachedAt: Date.now() },
    })
    await db.streams.put(stream)
    return streamId
  }

  beforeEach(async () => {
    await clearAllCachedData()
  })

  afterEach(() => {
    clearStreamNameCache()
    vi.restoreAllMocks()
  })

  it("seals the new name and persists a sealed-only update (no plaintext) for an encrypted scratchpad", async () => {
    const unlockedSession = {
      status: "unlocked",
      keyId: "e2ek_alice",
      publicKey: null,
      privateKey: {} as CryptoKey,
      deviceTrusted: true,
      error: null,
    } as never
    vi.spyOn(e2eSession, "getE2eSessionState").mockReturnValue(unlockedSession)
    vi.spyOn(e2eSession, "useE2eSession").mockReturnValue(unlockedSession)
    vi.spyOn(streamKeyCache, "resolveCurrentStreamKey").mockResolvedValue({
      key: new Uint8Array(32),
      keyGeneration: 0,
    } as never)
    vi.spyOn(messageEnvelope, "sealStreamName").mockResolvedValue({ ciphertext: "Y3Q=", envelope: { v: 1 } as never })

    const streamId = await seedScratchpad({
      e2eEnabled: true,
      sealedNameCiphertext: "old_ct",
      sealedNameEnvelope: { v: 0 },
    })
    const update = vi.fn().mockImplementation(async (_ws: string, id: string, data: Record<string, unknown>) => ({
      id,
      workspaceId: "ws_1",
      type: "scratchpad",
      displayName: null,
      slug: null,
      description: null,
      visibility: "private",
      parentStreamId: null,
      parentMessageId: null,
      rootStreamId: null,
      companionMode: "on",
      companionPersonaId: null,
      createdBy: "member_1",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      archivedAt: null,
      e2eEnabled: true,
      ...data,
    }))

    const queryClient = new QueryClient()
    const { result, unmount } = renderHook(() => useStreamOrDraft("ws_1", streamId), {
      wrapper: createWrapper(queryClient, { streamService: { update } }),
    })

    await waitFor(() => {
      expect(result.current.stream?.e2eEnabled).toBe(true)
      expect(result.current.canRename).toBe(true)
    })

    await act(async () => {
      await result.current.rename("Therapy notes")
    })

    expect(update).toHaveBeenCalledWith("ws_1", streamId, {
      sealedNameCiphertext: "Y3Q=",
      sealedNameEnvelope: { v: 1 },
    })
    expect(update.mock.calls[0]![2]).not.toHaveProperty("displayName")

    expect(getCachedStreamName(streamNameCacheKey("ws_1", streamId, "Y3Q="))).toBe("Therapy notes")

    const persisted = await db.streams.get(["ws_1", streamId])
    expect(persisted).toMatchObject({ sealedNameCiphertext: "Y3Q=", displayName: null })

    unmount()
  })

  it("does not let a delayed rename response replace a newer title revision", async () => {
    const streamId = await seedScratchpad({
      e2eEnabled: false,
      displayName: "Newer socket title",
      displayNameSource: "explicit",
      displayNameRevision: 2,
    })
    const newer = (await db.streams.get(["ws_1", streamId]))!
    const delayed = {
      ...newer,
      displayName: "Stale response title",
      displayNameRevision: 1,
      _cachedAt: undefined,
    }
    const update = vi.fn().mockResolvedValue(delayed)
    const queryClient = new QueryClient()
    queryClient.setQueryData(streamKeys.detail("ws_1", streamId), newer)
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", streamId), { stream: newer })
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), { streams: [newer] })

    const { result } = renderHook(() => useStreamOrDraft("ws_1", streamId), {
      wrapper: createWrapper(queryClient, { streamService: { update } }),
    })
    await waitFor(() => expect(result.current.stream?.id).toBe(streamId))

    await act(async () => {
      await result.current.rename("Attempted rename")
    })

    expect((await db.streams.get(["ws_1", streamId]))?.displayName).toBe("Newer socket title")
    expect(queryClient.getQueryData<{ displayName: string }>(streamKeys.detail("ws_1", streamId))?.displayName).toBe(
      "Newer socket title"
    )
    expect(
      queryClient.getQueryData<{ stream: { displayName: string } }>(streamKeys.bootstrap("ws_1", streamId))?.stream
        .displayName
    ).toBe("Newer socket title")
    expect(
      queryClient.getQueryData<{ streams: Array<{ displayName: string }> }>(workspaceKeys.bootstrap("ws_1"))?.streams[0]
        ?.displayName
    ).toBe("Newer socket title")
  })
})

describe("useStreamOrDraft virtual DM redirect keeps drafts per workspace", () => {
  const virtualScope = "stream:draft_dm_member_2"
  const realScope = "stream:stream_dm_1"

  const doc = (text: string): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })

  function draft(id: string, workspaceId: string, scope: string, text: string, clientUpdatedAt: number): CachedDraft {
    return { id, workspaceId, scope, contentJson: doc(text), attachments: [], clientUpdatedAt }
  }

  async function seedDrafts(rows: Array<[CachedDraft, loaded: boolean]>): Promise<void> {
    await db.drafts.bulkPut(rows.map(([row]) => row))
    await db.composerLoaded.bulkPut(
      rows
        .filter(([, loaded]) => loaded)
        .map(([row]) => ({ scope: row.scope, workspaceId: row.workspaceId, draftId: row.id }))
    )
  }

  beforeEach(async () => {
    await clearAllCachedData()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    await seedWorkspaceUser("ws_1", "member_1")
    await db.workspaceUsers.update(["ws_1", "member_1"], { workosUserId: "workos_1" })
    await seedWorkspaceUser("ws_1", "member_2")
    await db.dmPeers.put({
      id: "ws_1:stream_dm_1",
      workspaceId: "ws_1",
      userId: "member_2",
      streamId: "stream_dm_1",
      _cachedAt: 1,
    })
  })

  it("should carry the virtual draft into the real DM and stash the draft already there", async () => {
    await seedDrafts([
      [draft("draft_virtual", "ws_1", virtualScope, "virtual", 1000), true],
      [draft("draft_real", "ws_1", realScope, "real", 2000), true],
    ])

    renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(new QueryClient()),
    })
    await waitFor(async () => expect(await db.drafts.get("draft_virtual")).toBeUndefined())

    const loadedId = (await db.composerLoaded.get(["ws_1", realScope]))?.draftId
    expect({
      loaded: loadedId ? (await db.drafts.get(loadedId))?.contentJson : undefined,
      stashed: await db.drafts.get("draft_real"),
    }).toEqual({
      loaded: doc("virtual"),
      stashed: expect.objectContaining({ scope: realScope, contentJson: doc("real"), stashedAt: expect.any(Number) }),
    })
  })

  it("should move stashed drafts to the real DM scope and sync them when the virtual DM redirects", async () => {
    await seedDrafts([
      [draft("draft_virtual", "ws_1", virtualScope, "typing", 1000), true],
      [{ ...draft("draft_stash", "ws_1", virtualScope, "stashed", 900), stashedAt: 950 }, false],
    ])

    renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(new QueryClient()),
    })
    await waitFor(async () => expect((await db.drafts.get("draft_stash"))?.scope).toBe(realScope))

    expect(await db.drafts.get("draft_virtual")).toBeUndefined()
    const stashOps = (await db.pendingOperations.toArray())
      .filter((op) => op.payload.draftId === "draft_stash")
      .map((op) => op.type)
    expect(stashOps).toEqual(["upsert_draft"])
  })

  it("should carry unsaved virtual text into the real DM and stash the real DM's draft", async () => {
    await seedDrafts([
      [draft("draft_real", "ws_1", realScope, "real", 2000), true],
      [{ ...draft("draft_stash", "ws_1", virtualScope, "stashed", 900), stashedAt: 950 }, false],
    ])
    stageDraftContent("ws_1", virtualScope, doc("unsaved virtual"))

    renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(new QueryClient()),
    })
    await waitFor(async () => expect((await db.drafts.get("draft_stash"))?.scope).toBe(realScope))

    const loadedId = (await db.composerLoaded.get(["ws_1", realScope]))?.draftId
    expect({
      loaded: loadedId ? (await db.drafts.get(loadedId))?.contentJson : undefined,
      realStashed: (await db.drafts.get("draft_real"))?.stashedAt,
      stagedVirtual: readStagedDraft("ws_1", virtualScope),
    }).toEqual({ loaded: doc("unsaved virtual"), realStashed: expect.any(Number), stagedVirtual: null })
  })

  it("should move stashed drafts to the real DM scope when the virtual composer has no loaded draft", async () => {
    await seedDrafts([[{ ...draft("draft_stash", "ws_1", virtualScope, "stashed", 900), stashedAt: 950 }, false]])

    renderHook(() => useStreamOrDraft("ws_1", "draft_dm_member_2"), {
      wrapper: createWrapper(new QueryClient()),
    })

    await waitFor(async () => expect((await db.drafts.get("draft_stash"))?.scope).toBe(realScope))
  })
})
