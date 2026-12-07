import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import type { Message, StreamWithPreview } from "@threahq/types"
import { render, screen, userEvent, waitFor } from "@/test"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the card's real live read
import { db, type CachedEvent } from "@/db"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as syncEngineModule from "@/sync/sync-engine"
import { StreamHoverCard, type SidebarHoverIntent } from "./stream-hover-card"

const WS = "ws_1"
const STREAM = { id: "stream_general", type: "channel", slug: "general" } as StreamWithPreview

function messageRow(
  sequence: number,
  messageId: string,
  payload: Record<string, unknown> = {},
  row: Partial<CachedEvent> = {}
): CachedEvent {
  return {
    id: `evt_${sequence}`,
    workspaceId: WS,
    streamId: STREAM.id,
    sequence: String(sequence),
    _sequenceNum: sequence,
    eventType: "message_created",
    payload: { messageId, contentMarkdown: messageId, reactions: {}, ...payload },
    actorId: "usr_ana",
    actorType: "user",
    createdAt: "2026-09-23T09:00:00.000Z",
    _cachedAt: sequence,
    ...row,
  } as CachedEvent
}

let sequence = 0

function answer(messageId: string, emoji: string): ReactionAnswer {
  return {
    message: { id: messageId, streamId: STREAM.id } as Message,
    reaction: { emoji, userId: "usr_me", sequence: String(++sequence) },
  }
}

function setup(reaction: ReactionAnswer) {
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue({
    emojis: [
      { shortcode: "+1", emoji: "👍", type: "native", group: "people", order: 1, aliases: ["+1", "thumbsup"] },
      { shortcode: "fire", emoji: "🔥", type: "native", group: "nature", order: 2, aliases: [] },
    ],
    emojiWeights: {},
  } as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceMetadata>)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
    { id: "usr_ana", workspaceId: WS, name: "Ana", slug: "ana", avatarUrl: null },
  ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([])
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([])
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamReadStates").mockReturnValue([])
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  vi.spyOn(hooksModule, "useUnreadCounts").mockReturnValue({
    markAsRead: vi.fn(),
  } as unknown as ReturnType<typeof hooksModule.useUnreadCounts>)
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    kickOperationQueue: vi.fn(),
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: null,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  const addReaction = vi.spyOn(messagesApi, "addReaction").mockResolvedValue(reaction)
  const removeReaction = vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(reaction)

  const hover = { enabled: true, open: true, setOpen: vi.fn(), close: vi.fn() } as unknown as SidebarHoverIntent
  render(
    <MemoryRouter>
      <StreamHoverCard hover={hover} workspaceId={WS} stream={STREAM} unreadCount={0}>
        <button type="button">row</button>
      </StreamHoverCard>
    </MemoryRouter>
  )
  return { addReaction, removeReaction }
}

function messageIds() {
  return Array.from(document.querySelectorAll("[data-message-id]")).map((el) => el.getAttribute("data-message-id"))
}

describe("StreamHoverCard", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.events.clear()
    await db.pendingOperations.clear()
  })

  it("should show the stream's stored messages oldest first, skipping deleted and unsent ones, and follow new arrivals", async () => {
    await db.events.bulkPut([
      messageRow(1, "msg_a"),
      messageRow(2, "msg_deleted", { deletedAt: "2026-09-23T09:05:00.000Z" }),
      messageRow(3, "msg_b"),
      messageRow(1700000000000, "msg_pending", {}, { _status: "pending" }),
      { ...messageRow(4, "msg_other"), id: "evt_other", streamId: "stream_other" },
    ])
    setup(answer("msg_a", ":+1:"))

    await waitFor(() => expect(messageIds()).toEqual(["msg_a", "msg_b"]))

    await db.events.put(messageRow(5, "msg_c"))
    await waitFor(() => expect(messageIds()).toEqual(["msg_a", "msg_b", "msg_c"]))
  })

  it("should count the viewer's reaction from the request's answer, before any event from the server", async () => {
    await db.events.put(messageRow(1, "msg_a", { reactions: { ":+1:": ["usr_ana"] } }))
    const { addReaction } = setup(answer("msg_a", ":+1:"))

    await userEvent.click(await screen.findByRole("button", { name: /👍\s*1/ }))
    expect(addReaction).toHaveBeenCalledWith(WS, "msg_a", "👍")

    expect(await screen.findByRole("button", { name: /👍\s*2/ })).toBeInTheDocument()
  })

  it("should remove the pill from the request's answer when the viewer takes back the only reaction, before any event from the server", async () => {
    await db.events.put(messageRow(1, "msg_a", { reactions: { ":fire:": ["usr_me"] } }))
    const { removeReaction } = setup(answer("msg_a", ":fire:"))

    await userEvent.click(await screen.findByRole("button", { name: /🔥\s*1/ }))
    expect(removeReaction).toHaveBeenCalledWith(WS, "msg_a", ":fire:")

    await waitFor(() => expect(screen.queryByRole("button", { name: /🔥/ })).not.toBeInTheDocument())
    expect(screen.getByRole("button", { name: "Add reaction" })).toBeInTheDocument()
  })

  it("should take back the viewer's reaction stored under an alias at once while offline", async () => {
    await db.events.put(messageRow(1, "msg_a", { reactions: { ":thumbsup:": ["usr_me"] } }))
    const { removeReaction } = setup(answer("msg_a", ":thumbsup:"))
    removeReaction.mockRejectedValue(new TypeError("Failed to fetch"))

    await userEvent.click(await screen.findByRole("button", { name: /👍\s*1/ }))

    await waitFor(() => expect(screen.queryByRole("button", { name: /👍/ })).not.toBeInTheDocument())
    expect((await db.pendingOperations.toArray()).map(({ type, payload }) => ({ type, key: payload.key }))).toEqual([
      { type: "remove_reaction", key: ":thumbsup:" },
    ])
  })

  it("should add to the pill the viewer clicked, not take back their reaction stored under its alias", async () => {
    await db.events.put(messageRow(1, "msg_a", { reactions: { ":+1:": ["usr_ana"], ":thumbsup:": ["usr_me"] } }))
    const { addReaction, removeReaction } = setup(answer("msg_a", ":+1:"))

    const pills = await screen.findAllByRole("button", { name: /👍\s*1/ })
    await userEvent.click(pills[0])

    expect({ added: addReaction.mock.calls, removed: removeReaction.mock.calls }).toEqual({
      added: [[WS, "msg_a", "👍"]],
      removed: [],
    })
  })
})
