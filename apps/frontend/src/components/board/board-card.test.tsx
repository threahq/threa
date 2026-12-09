import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { type BoardPostMessage } from "@threahq/types"
import { BoardCard } from "./board-card"
import type { BoardViewPost } from "@/hooks/use-stable-board-view"
import {
  ServicesProvider,
  PanelProvider,
  TraceProvider,
  MediaGalleryProvider,
  PendingMessagesProvider,
  SettingsProvider,
} from "@/contexts"
import { TooltipProvider } from "@/components/ui/tooltip"
import { __clearBoardRailRegistry } from "@/hooks/use-board-card-messages"
import { __clearConversationGraphRegistry } from "@/hooks/use-conversation-graph"
import { __resetCollapseCacheForTests } from "@/lib/markdown/collapse-cache"
import { resetAgentActivityStore } from "@/stores/agent-activity-store"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the real rail read path
import { db, type CachedEvent } from "@/db"
import * as conversationReadModule from "@/components/message/conversation-read-context"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as messageReactionsModule from "@/hooks/use-message-reactions"
import * as userProfileModule from "@/components/user-profile"
import * as syncEngineModule from "@/sync/sync-engine"
import * as contextsModule from "@/contexts"
import * as queueDraftModule from "@/hooks/use-queue-draft-message"
import * as streamStoreModule from "@/stores/stream-store"
import * as revealAnchorModule from "@/hooks/use-board-card-reveal-anchor"
import * as openAsideModule from "@/hooks/use-open-aside"
import { spyOnExport } from "@/test/spy"

const WS = "ws_1"
const STREAM = "stream_1"
const THREAD = "stream_thread_1"

function openingMessage(overrides: Partial<BoardPostMessage> = {}): BoardPostMessage {
  return {
    id: "m_open",
    streamId: STREAM,
    authorId: "usr_other",
    authorType: "user",
    contentMarkdown: "Opening body.",
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: "2026-06-22T12:00:00.000Z",
    editedAt: null,
    ...overrides,
  }
}

function makePost(
  conversation: Record<string, unknown> = {},
  openingOverrides: Partial<BoardPostMessage> = {}
): BoardViewPost {
  const opening = openingMessage(openingOverrides)
  return {
    id: "conv_1",
    workspaceId: WS,
    _lastActivityMs: 0,
    _cachedAt: 0,
    streamIds: [STREAM],
    conversation: {
      id: "conv_1",
      streamId: STREAM,
      messageIds: ["m_open"],
      lastActivityAt: "2026-06-22T12:00:00.000Z",
      ...conversation,
    },
    openingMessage: opening,
    recentMessages: [],
    totalReplies: 0,
  } as unknown as BoardViewPost
}

function mountCard(post: BoardViewPost = makePost(), conversations: Record<string, unknown> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (current: BoardViewPost) => cardTree(current, conversations, queryClient)
  const result = render(tree(post))
  return { ...result, rerenderPost: (next: BoardViewPost) => result.rerender(tree(next)) }
}

function cardTree(post: BoardViewPost, conversations: Record<string, unknown>, queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ServicesProvider services={{ conversations: conversations as never }}>
          <MemoryRouter initialEntries={[`/w/${WS}/board`]}>
            <SettingsProvider>
              <TraceProvider>
                <PanelProvider>
                  <MediaGalleryProvider>
                    <PendingMessagesProvider>
                      <BoardCard workspaceId={WS} post={post} contextLabel="#general" streamType="channel" />
                    </PendingMessagesProvider>
                  </MediaGalleryProvider>
                </PanelProvider>
              </TraceProvider>
            </SettingsProvider>
          </MemoryRouter>
        </ServicesProvider>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

function sessionEvent(
  eventType: "agent_session:started" | "agent_session:completed" | "agent_session:interrupted",
  seconds: number,
  payload: Record<string, unknown>
): CachedEvent {
  return {
    id: `${eventType}_${seconds}`,
    workspaceId: WS,
    streamId: STREAM,
    sequence: String(seconds),
    _sequenceNum: seconds,
    eventType,
    payload,
    actorId: "persona_1",
    actorType: "persona",
    createdAt: `2026-06-22T12:00:${String(seconds).padStart(2, "0")}.000Z`,
    _cachedAt: seconds,
  }
}

function commandEvent(
  eventType: "command_dispatched" | "command_completed" | "command_failed",
  seconds: number,
  actorId: string,
  payload: Record<string, unknown>,
  hostStreamId: string = STREAM
): CachedEvent {
  return {
    id: `${eventType}_${seconds}`,
    workspaceId: WS,
    streamId: hostStreamId,
    sequence: String(seconds),
    _sequenceNum: seconds,
    eventType,
    payload,
    actorId,
    actorType: "user",
    createdAt: `2026-06-22T12:00:${String(seconds).padStart(2, "0")}.000Z`,
    _cachedAt: seconds,
  }
}

const readValue = { state: () => "ungated" as const, markReadUpToHere: vi.fn(), markUnread: vi.fn() }

beforeEach(async () => {
  resetAgentActivityStore()
  __clearBoardRailRegistry()
  __clearConversationGraphRegistry()
  __resetCollapseCacheForTests()
  await db.events.clear()
  await db.conversationMessages.clear()
  resetConversationMessageSnapshots()
  await db.conversations.clear()
  await db.streams.clear()
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue(undefined as never)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  vi.spyOn(queueDraftModule, "useQueueDraftMessage").mockReturnValue({
    queueDraftMessage: vi.fn().mockResolvedValue({ clientId: "client_1" }),
    currentUserId: "usr_me",
  } as unknown as ReturnType<typeof queueDraftModule.useQueueDraftMessage>)
  vi.spyOn(messageReactionsModule, "useMessageReactions").mockReturnValue({
    addReaction: vi.fn(),
    removeReaction: vi.fn(),
    toggleReaction: vi.fn(),
    toggleByEmoji: vi.fn(),
  } as unknown as ReturnType<typeof messageReactionsModule.useMessageReactions>)
  vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({ openUserProfile: vi.fn(), openBotProfile: vi.fn() })
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    setBoardStreamIds: vi.fn(),
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { timezone: "UTC", locale: "en-US" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
})

afterEach(() => vi.restoreAllMocks())

describe("BoardCard unread dot", () => {
  it("shows the unread dot when the conversation has an effectively-unread member message", async () => {
    vi.spyOn(conversationReadModule, "useConversationReadController").mockReturnValue({
      value: readValue,
      hasUnread: () => true,
      markReadSilently: () => Promise.resolve(),
      setExplicitUnreadListener: () => {},
      getReadTruth: () => ({ lastReadSequence: null, readMessageIds: [] }),
    })
    mountCard()
    expect(await screen.findByLabelText("Unread")).toBeTruthy()
  })
})

describe("BoardCard agent activity", () => {
  beforeEach(() => {
    vi.spyOn(conversationReadModule, "useConversationReadController").mockReturnValue({
      value: readValue,
      hasUnread: () => false,
      markReadSilently: () => Promise.resolve(),
      setExplicitUnreadListener: () => {},
      getReadTruth: () => ({ lastReadSequence: null, readMessageIds: [] }),
    })
  })

  it("renders an agent session whose invoking message is a conversation member", async () => {
    await db.events.bulkPut([
      sessionEvent("agent_session:started", 30, {
        sessionId: "sess_A",
        triggerMessageId: "m_open",
        personaName: "Ariadne",
      }),
      sessionEvent("agent_session:completed", 40, {
        sessionId: "sess_A",
        stepCount: 3,
        duration: 1200,
        messageCount: 1,
      }),
    ])
    mountCard()
    expect(await screen.findByText("Session complete")).toBeTruthy()
  })

  it("renders the command chip for a command dispatched into this conversation, and drops another member's", async () => {
    await db.events.bulkPut([
      commandEvent("command_dispatched", 50, "usr_me", {
        commandId: "cmd_1",
        name: "compact",
        args: "",
        status: "dispatched",
        conversationId: "conv_1",
      }),
      commandEvent("command_completed", 51, "usr_me", { commandId: "cmd_1" }),
      commandEvent("command_dispatched", 52, "usr_other", {
        commandId: "cmd_other",
        name: "kick",
        args: "",
        status: "dispatched",
        conversationId: "conv_1",
      }),
    ])
    mountCard()
    expect(await screen.findByText("/compact")).toBeTruthy()
    expect(screen.getByText("completed")).toBeTruthy()
    expect(screen.queryByText("/kick")).toBeNull()
  })

  it("does NOT render a session whose invoking message is not a conversation member", async () => {
    await db.events.bulkPut([
      sessionEvent("agent_session:started", 30, {
        sessionId: "sess_B",
        triggerMessageId: "m_outsider",
        personaName: "Ariadne",
      }),
      sessionEvent("agent_session:completed", 40, {
        sessionId: "sess_B",
        stepCount: 3,
        duration: 1200,
        messageCount: 1,
      }),
    ])
    mountCard()
    await screen.findByText("Opening body.")
    expect(screen.queryByText("Session complete")).toBeNull()
  })
})

function delegationEvent(
  eventType: "delegation:created" | "delegation:status_changed",
  seconds: number,
  payload: Record<string, unknown>
): CachedEvent {
  return {
    id: `${eventType}_${seconds}`,
    workspaceId: WS,
    streamId: STREAM,
    sequence: String(seconds),
    _sequenceNum: seconds,
    eventType,
    payload,
    actorId: "persona_1",
    actorType: "persona",
    createdAt: `2026-06-22T12:00:${String(seconds).padStart(2, "0")}.000Z`,
    _cachedAt: seconds,
  }
}

describe("BoardCard delegations", () => {
  beforeEach(() => {
    vi.spyOn(conversationReadModule, "useConversationReadController").mockReturnValue({
      value: readValue,
      hasUnread: () => false,
      markReadSilently: () => Promise.resolve(),
      setExplicitUnreadListener: () => {},
      getReadTruth: () => ({ lastReadSequence: null, readMessageIds: [] }),
    })
  })

  it("shows a delegation card for a delegation created from its conversation", async () => {
    await db.events.bulkPut([
      delegationEvent("delegation:created", 30, {
        delegationId: "dlg_1",
        title: "Add rate limiting",
        brief: "Token bucket.",
        contextRefs: [],
        sourceConversationId: "conv_1",
      }),
      delegationEvent("delegation:created", 40, {
        delegationId: "dlg_2",
        title: "Somebody else's task",
        brief: "Not here.",
        contextRefs: [],
        sourceConversationId: "conv_other",
      }),
    ])
    mountCard()
    expect(await screen.findByText("Add rate limiting")).toBeTruthy()
    expect(screen.queryByText("Somebody else's task")).toBeNull()
  })
})

describe("BoardCard conversation actions", () => {
  beforeEach(() => {
    vi.spyOn(conversationReadModule, "useConversationReadController").mockReturnValue({
      value: readValue,
      hasUnread: () => false,
      markReadSilently: () => Promise.resolve(),
      setExplicitUnreadListener: () => {},
      getReadTruth: () => ({ lastReadSequence: null, readMessageIds: [] }),
    })
  })

  it("marks the conversation resolved from the ⋯ menu", async () => {
    const user = userEvent.setup()
    const updateConversation = vi.fn().mockResolvedValue({
      conversation: { id: "conv_1", status: "resolved", messageIds: ["m_open"] },
    })
    mountCard(makePost({ topicSummary: "Rotate the API tokens", status: "active" }), { updateConversation })

    await user.click(await screen.findByRole("button", { name: "Conversation actions" }))
    await user.click(await screen.findByText("Mark resolved"))

    await waitFor(() => expect(updateConversation).toHaveBeenCalledWith(WS, "conv_1", { status: "resolved" }))
  })
})

describe("BoardCard collapse", () => {
  beforeEach(() => {
    vi.spyOn(conversationReadModule, "useConversationReadController").mockReturnValue({
      value: readValue,
      hasUnread: () => false,
      markReadSilently: () => Promise.resolve(),
      setExplicitUnreadListener: () => {},
      getReadTruth: () => ({ lastReadSequence: null, readMessageIds: [] }),
    })
  })

  it("folds from the header control and names the folded message count", async () => {
    const user = userEvent.setup()
    mountCard(makePost({ topicSummary: "Rotate the API tokens" }))
    await screen.findByText("Opening body.")

    await user.click(screen.getByLabelText("Collapse conversation"))

    expect(screen.getByText("Rotate the API tokens")).toBeTruthy()
    expect(screen.getByText("1 message")).toBeTruthy()
    expect(screen.getByText("Opening body.")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Collapsed card settings" }).getAttribute("href")).toMatch(
      /[?&]setting=board-card-collapse-to$/
    )

    await user.click(screen.getByLabelText("Expand conversation"))
    expect(await screen.findByText("Opening body.")).toBeTruthy()
    expect(screen.queryByText("1 message")).toBeNull()
  })
})

describe("BoardCard deleted messages", () => {
  it("renders a tombstone, not a blank row, for a deleted reply on the cached projection", async () => {
    const post = makePost({ messageIds: ["m_open", "m_r1"] })
    ;(post as unknown as { recentMessages: unknown[] }).recentMessages = [
      {
        id: "m_r1",
        streamId: STREAM,
        authorId: "usr_other",
        authorType: "user",
        contentMarkdown: "",
        reactions: {},
        attachments: [],
        linkPreviews: [],
        createdAt: "2026-06-22T12:05:00.000Z",
        editedAt: null,
        deletedAt: "2026-06-22T12:06:00.000Z",
      },
    ]
    ;(post as unknown as { totalReplies: number }).totalReplies = 1
    const { container } = mountCard(post)

    expect(await screen.findByText("This message was deleted")).toBeTruthy()
    expect(container.querySelector('[data-message-id="m_r1"]')?.textContent).toBe("This message was deleted")
  })
})

function messageEvent(
  messageId: string,
  contentMarkdown: string,
  seconds: number,
  deletedAt?: string,
  hostStreamId: string = STREAM
): CachedEvent {
  return {
    ...sessionEvent("agent_session:started", seconds, { messageId, contentMarkdown, reactions: {}, deletedAt }),
    id: `evt_${messageId}`,
    streamId: hostStreamId,
    eventType: "message_created",
    actorId: "usr_me",
    actorType: "user",
  }
}

function settlingParts(container: HTMLElement, messageId: string) {
  const row = container.querySelector(`[data-message-id="${messageId}"]`) as HTMLElement | null
  if (!row) throw new Error(`no row for ${messageId}`)
  const rail = row.querySelector(".border-dashed") as HTMLElement | null
  const content = row.querySelector(".message-content") as HTMLElement | null
  return { row, rail, content }
}

describe("BoardCard settling mark", () => {
  function settlingPost(ids: string[], conversation: Record<string, unknown> = {}) {
    const post = makePost(conversation)
    ;(post as unknown as { settlingMessageIds: string[] }).settlingMessageIds = ids
    return post
  }

  it("wears the dashed rail and muted content when the row is in settlingMessageIds", async () => {
    const { container } = mountCard(settlingPost(["m_open"]))
    await screen.findByText("Opening body.")

    const { row, rail, content } = settlingParts(container, "m_open")
    expect(row.hasAttribute("data-settling")).toBe(true)
    expect(rail?.className).toContain("border-muted-foreground/40")
    expect(content?.className).toContain("opacity-70")
    expect(screen.getByText("Still settling — this message may move to another topic")).toBeTruthy()
  })
})

describe("BoardCard settling actions", () => {
  function settlingPost(ids: string[]) {
    const post = makePost()
    ;(post as unknown as { settlingMessageIds: string[] }).settlingMessageIds = ids
    return post
  }

  it("settles the message on click and stays silent about it (INV-63)", async () => {
    const settleMessage = vi.fn().mockResolvedValue({
      conversation: { id: "conv_1", streamId: STREAM, messageIds: ["m_open"] },
      previousConversation: null,
      settlingMessageIds: [],
    })
    const success = vi.spyOn(toast, "success")
    mountCard(settlingPost(["m_open"]), { settleMessage })
    await screen.findByText("Opening body.")

    await userEvent.click(screen.getByLabelText("Keep here"))

    await waitFor(() => expect(settleMessage).toHaveBeenCalledWith(WS, "conv_1", "m_open"))
    expect(success).not.toHaveBeenCalled()
  })
})

describe("BoardCard backfill invalidation", () => {
  it("refetches when membership gains an id neither the rail nor the store can render", async () => {
    const getBoardMessages = vi
      .fn()
      .mockResolvedValue([
        openingMessage(),
        openingMessage({ id: "m_r1", contentMarkdown: "Reply body.", createdAt: "2026-06-22T12:00:10.000Z" }),
      ])
    await db.events.bulkPut([messageEvent("m_open", "Opening body.", 10)])
    const post = makePost({ messageIds: ["m_open", "m_r1"] })
    ;(post as unknown as { totalReplies: number }).totalReplies = 1
    const { rerenderPost } = mountCard(post, { getBoardMessages })

    await waitFor(() => expect(getBoardMessages).toHaveBeenCalledTimes(1))

    const grown = makePost({ messageIds: ["m_open", "m_r1", "m_r2"] })
    ;(grown as unknown as { totalReplies: number }).totalReplies = 2
    act(() => rerenderPost(grown))

    await waitFor(() => expect(getBoardMessages.mock.calls.length).toBeGreaterThan(1))
  })
})

async function seedLedgerRail(count: number, options: { deletedIndex?: number } = {}) {
  const ids = Array.from({ length: count }, (_, i) => `m_r${i + 1}`)
  await db.events.bulkPut([
    messageEvent("m_open", "Opening body.", 10),
    ...ids.map((id, i) =>
      messageEvent(
        id,
        `Reply ${i + 1}.\n\nBody of reply ${i + 1}.`,
        11 + i,
        options.deletedIndex === i ? "2026-06-22T12:05:00.000Z" : undefined
      )
    ),
  ])
  const post = makePost({ messageIds: ["m_open", ...ids] })
  ;(post as unknown as { totalReplies: number }).totalReplies = options.deletedIndex === undefined ? count : count - 1
  return post
}

const ledgerRows = (container: HTMLElement) => container.querySelectorAll("[data-ledger-row]")

describe("BoardCard ledger", () => {
  it("keeps the newest reply full and renders every older one as a lead line", async () => {
    const { container } = mountCard(await seedLedgerRail(8))

    expect(await screen.findByText("Body of reply 8.")).toBeTruthy()
    await waitFor(() => expect(ledgerRows(container).length).toBe(7))
    expect(screen.getByText("Reply 7.")).toBeTruthy()
    expect(screen.queryByText("Body of reply 7.")).toBeNull()
    expect(screen.queryByText("Body of reply 1.")).toBeNull()
    expect(screen.queryByText(/earlier/)).toBeNull()
  })

  it("collapses the mass above the ledger window into one head row linking to the panel", async () => {
    const { container } = mountCard(await seedLedgerRail(20))

    const head = await screen.findByText(/^4 earlier · /)
    expect(ledgerRows(container).length).toBe(15)
    expect(head.closest("a")?.getAttribute("href")).toBe(`/w/${WS}/board?panel=conv:conv_1`)
    expect(screen.queryByText("Reply 4.")).toBeNull()
    expect(screen.getByText("Reply 5.")).toBeTruthy()
  })

  it("opens a ledger row into the full message in place, and minimizes it back to a lead", async () => {
    mountCard(await seedLedgerRail(8))

    await userEvent.click(await screen.findByText("Reply 3."))
    expect(await screen.findByText("Body of reply 3.")).toBeTruthy()

    await userEvent.click(screen.getByLabelText("Collapse message"))
    await waitFor(() => expect(screen.queryByText("Body of reply 3.")).toBeNull())
    expect(screen.getByText("Reply 3.")).toBeTruthy()
  })

  it("never demotes a full row to a lead: a newer reply extends the tail instead of rolling it", async () => {
    const post = await seedLedgerRail(8)
    const { container, rerenderPost } = mountCard(post)

    await screen.findByText("Body of reply 8.")
    await waitFor(() => expect(ledgerRows(container).length).toBe(7))

    await db.events.bulkPut([messageEvent("m_r9", "Reply 9.\n\nBody of reply 9.", 19)])
    const grown = makePost({ messageIds: ["m_open", ...Array.from({ length: 9 }, (_, i) => `m_r${i + 1}`)] })
    ;(grown as unknown as { totalReplies: number }).totalReplies = 9
    act(() => rerenderPost(grown))

    expect(await screen.findByText("Body of reply 9.")).toBeTruthy()
    expect(screen.getByText("Body of reply 8.")).toBeTruthy()
    expect(container.querySelector('[data-message-row][data-message-id="m_r8"]')).toBeTruthy()
    expect(container.querySelector('[data-ledger-row][data-message-id="m_r8"]')).toBeNull()
    expect(ledgerRows(container).length).toBe(7)
  })

  it("says it is loading, then offers a retry, when the earlier mass is only on the server", async () => {
    const getBoardMessages = vi.fn().mockRejectedValue(new Error("offline"))
    await db.events.bulkPut([messageEvent("m_open", "Opening body.", 10), messageEvent("m_r9", "Reply 9.", 30)])
    const post = makePost({ messageIds: ["m_open", ...Array.from({ length: 9 }, (_, i) => `m_r${i + 1}`)] })
    ;(post as unknown as { totalReplies: number }).totalReplies = 9
    mountCard(post, { getBoardMessages })

    expect(await screen.findByText("Loading older messages…")).toBeTruthy()
    const failed = await screen.findByText("Couldn't load older messages. Retry.", undefined, { timeout: 5000 })
    expect(screen.queryByText(/earlier/)).toBeNull()

    getBoardMessages.mockClear()
    await userEvent.click(failed)
    await waitFor(() => expect(getBoardMessages).toHaveBeenCalled())
  })
})

function stubIntersectionObserver(initiallyIntersecting: boolean) {
  interface Entry {
    isIntersecting: boolean
    target: Element
    boundingClientRect: { top: number }
    rootBounds: { top: number }
  }
  const live = new Set<{ cb: (entries: Entry[]) => void; targets: Set<Element> }>()
  let intersecting = initiallyIntersecting
  let targetTop = 0
  class Stub {
    private entry = { cb: (_: Entry[]) => {}, targets: new Set<Element>() }
    constructor(cb: (entries: Entry[]) => void) {
      this.entry.cb = cb
      live.add(this.entry)
    }
    observe(target: Element) {
      this.entry.targets.add(target)
      this.entry.cb([
        { isIntersecting: intersecting, target, boundingClientRect: { top: targetTop }, rootBounds: { top: 0 } },
      ])
    }
    unobserve(target: Element) {
      this.entry.targets.delete(target)
    }
    disconnect() {
      live.delete(this.entry)
    }
  }
  vi.stubGlobal("IntersectionObserver", Stub)
  return (next: boolean, nextTargetTop = next ? 0 : 1) => {
    intersecting = next
    targetTop = nextTargetTop
    act(() => {
      for (const { cb, targets } of live)
        cb(
          [...targets].map((target) => ({
            isIntersecting: next,
            target,
            boundingClientRect: { top: targetTop },
            rootBounds: { top: 0 },
          }))
        )
    })
  }
}

describe("BoardCard backfill arming", () => {
  afterEach(() => vi.unstubAllGlobals())

  async function railResolvedIncompletePost() {
    await db.events.bulkPut([messageEvent("m_open", "Opening body.", 10)])
    const post = makePost({ messageIds: ["m_open", "m_r1"] })
    ;(post as unknown as { totalReplies: number }).totalReplies = 1
    return post
  }

  it("does not fetch on a projection-sourced card: its rail hasn't read yet", async () => {
    stubIntersectionObserver(true)
    const getBoardMessages = vi.fn().mockResolvedValue([])
    const post = makePost({ messageIds: ["m_open", "m_r1"] })
    ;(post as unknown as { totalReplies: number }).totalReplies = 1
    mountCard(post, { getBoardMessages })

    await screen.findByText("Opening body.")
    await waitFor(() => expect(screen.getByText(/1 earlier/)).toBeTruthy())
    expect(getBoardMessages).not.toHaveBeenCalled()
    expect(screen.queryByText("Loading older messages…")).toBeNull()
  })

  it("fetches once a rail-resolved incomplete card enters the viewport", async () => {
    const setIntersecting = stubIntersectionObserver(false)
    const getBoardMessages = vi.fn().mockResolvedValue([openingMessage()])
    mountCard(await railResolvedIncompletePost(), { getBoardMessages })

    await screen.findByText("Opening body.")
    expect(getBoardMessages).not.toHaveBeenCalled()

    setIntersecting(true)
    await waitFor(() => expect(getBoardMessages).toHaveBeenCalledTimes(1))
  })

  it("arms the reveal window on the backfill's rising edge, landmarked on a real row, and never while idle", async () => {
    const beginReveal = vi.fn()
    const closeReveal = vi.fn()
    spyOnExport(revealAnchorModule, "useBoardCardRevealAnchor").mockReturnValue((() => ({
      beginReveal,
      closeReveal,
    })) as never)
    stubIntersectionObserver(true)
    await db.events.bulkPut([messageEvent("m_open", "Opening body.", 10), messageEvent("m_r1", "Reply 1.", 11)])
    const complete = makePost({ messageIds: ["m_open", "m_r1"] })
    ;(complete as unknown as { totalReplies: number }).totalReplies = 1
    const idle = mountCard(complete, { getBoardMessages: vi.fn() })
    await screen.findByText("Reply 1.")
    expect(beginReveal).not.toHaveBeenCalled()
    idle.unmount()

    await db.events.clear()
    const getBoardMessages = vi.fn(() => new Promise<never>(() => {}))
    await db.events.bulkPut([messageEvent("m_open", "Opening body.", 10), messageEvent("m_r2", "Reply 2.", 12)])
    const post = makePost({ messageIds: ["m_open", "m_r1", "m_r2"] })
    ;(post as unknown as { totalReplies: number }).totalReplies = 2
    const { container } = mountCard(post, { getBoardMessages })

    await waitFor(() => expect(beginReveal).toHaveBeenCalled())
    const [options] = beginReveal.mock.calls.at(-1) as [{ mode: string; landmark: HTMLElement | null }]
    expect(options.mode).toBe("scroll")
    expect(options.landmark).toBe(container.querySelector('[data-message-row][data-message-id="m_r2"]'))
  })
})

describe("BoardCard — archived is read-only (INV-62)", () => {
  it("replaces the reply affordance with the archived notice", async () => {
    spyOnExport(streamStoreModule, "useStreamFromStore").mockReturnValue(((
      workspaceId: string | undefined,
      id: string | undefined
    ) =>
      workspaceId === WS && id === STREAM
        ? { id: STREAM, workspaceId: WS, type: "channel", archivedAt: "2026-06-23T12:00:00.000Z" }
        : undefined) as never)
    mountCard()
    expect(
      await screen.findByText("This conversation has been archived. It can be read but not extended.")
    ).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Write a reply…" })).toBeNull()
  })
})

describe("BoardCard — archived gating with no anchor stream row", () => {
  it("seals the card from the post's rootArchived verdict when the anchor row is absent", async () => {
    mountCard({ ...makePost(), rootArchived: true } as BoardViewPost)
    expect(
      await screen.findByText(
        "The stream this conversation belongs to has been archived. It can be read but not extended."
      )
    ).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Write a reply…" })).toBeNull()
  })
})

describe("BoardCard memo cards", () => {
  it("should render a cited memo's card from the rail row's memoEmbeds when the message comes from the events rail", async () => {
    const body = "See [Old label](memo:memo_1)"
    const event = messageEvent("m_open", body, 10)
    await db.events.bulkPut([
      {
        ...event,
        payload: {
          ...(event.payload as Record<string, unknown>),
          memoEmbeds: [
            {
              memoId: "memo_1",
              title: "Rotate tokens quarterly",
              knowledgeType: "decision",
              memoType: "message",
              tags: [],
              updatedAt: "2026-06-22T12:00:00.000Z",
            },
          ],
        },
      },
    ])
    const { container } = mountCard(makePost({}, { contentMarkdown: body }))

    await waitFor(() =>
      expect(container.querySelector('[data-type="memo-embed"]')?.textContent).toContain("Rotate tokens quarterly")
    )
  })
})

describe("BoardCard conversation aside", () => {
  it("should anchor the aside on a root row and leave a thread row unanchored when the card spans both", async () => {
    const user = userEvent.setup()
    const openAside = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(openAsideModule, "useOpenAside").mockReturnValue(openAside)
    spyOnExport(streamStoreModule, "useStreamFromStore").mockReturnValue(((
      workspaceId: string | undefined,
      id: string | undefined
    ) => {
      if (workspaceId !== WS) return undefined
      if (id === STREAM) return { id: STREAM, workspaceId: WS, type: "channel", archivedAt: null }
      if (id === THREAD) {
        return { id: THREAD, workspaceId: WS, type: "thread", parentStreamId: STREAM, rootStreamId: STREAM }
      }
      return undefined
    }) as never)
    await db.events.bulkPut([
      messageEvent("m_open", "Opening body.", 10),
      messageEvent("m_t1", "Reply in the thread.", 11, undefined, THREAD),
    ])
    mountCard({
      ...makePost({ messageIds: ["m_open", "m_t1"] }),
      streamIds: [STREAM, THREAD],
      totalReplies: 1,
    } as BoardViewPost)
    await screen.findByText("Reply in the thread.")

    for (const menu of screen.getAllByRole("button", { name: "Message actions" })) {
      await user.click(menu)
      await user.click(await screen.findByText("Open an aside here"))
    }

    const conversation = { kind: "conversation", hostStreamId: STREAM, conversationId: "conv_1" }
    expect(openAside.mock.calls.map(([target]) => target)).toEqual([
      { ...conversation, anchorId: "m_open" },
      { ...conversation, anchorId: undefined },
    ])
  })
})
