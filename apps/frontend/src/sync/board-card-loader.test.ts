import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import type { BoardPost } from "@threahq/types"
import { ApiError } from "@/api/client"
import { conversationsApi } from "@/api/conversations"
import { db } from "@/db"
import { conversationKeys } from "@/hooks/use-conversations"
import { registerWorkspaceSocketHandlers } from "./workspace-sync"

const WS = "ws_cards"
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 10, minute)).toISOString()

function conversation(id: string, minute: number, messageIds = [`${id}_msg`]) {
  return {
    id,
    streamId: "stream_1",
    messageIds,
    secondaryMessageIds: [],
    lastActivityAt: at(minute),
    updatedAt: at(minute),
  }
}

function card(id: string, minute: number, rest: Partial<BoardPost> = {}): BoardPost {
  return {
    conversation: conversation(id, minute),
    openingMessage: null,
    recentMessages: [],
    totalReplies: 0,
    streamIds: ["stream_1"],
    settlingMessageIds: [],
    isMine: false,
    rootStreamId: "stream_1",
    rootStreamType: "channel",
    rootArchived: false,
    ...rest,
  } as unknown as BoardPost
}

function connect({ boardOpen }: { boardOpen: boolean }) {
  const handlers = new Map<string, (payload: unknown) => Promise<void> | void>()
  const socket = {
    on: (event: string, handler: (payload: unknown) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
  } as unknown as Socket
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const listFetch = vi.fn().mockResolvedValue([])
  const queryKey = conversationKeys.workspaceList(WS, { lens: "all" })
  queryClient.setQueryData(queryKey, [])
  if (boardOpen)
    new QueryObserver(queryClient, { queryKey, queryFn: listFetch, staleTime: Infinity }).subscribe(() => {})
  const disconnect = registerWorkspaceSocketHandlers(socket, WS, queryClient, {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => null,
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  })
  const hear = (id: string, minute: number, messageIds?: string[]) =>
    handlers.get("conversation:updated")?.({ workspaceId: WS, conversation: conversation(id, minute, messageIds) })
  return { hear, disconnect, listFetch, cachedList: () => queryClient.getQueryData(queryKey) }
}

const onTheBoard = async () => (await db.conversations.where("workspaceId").equals(WS).toArray()).map(({ id }) => id)

describe("a conversation the Board does not have", () => {
  let getBoardPost: MockInstance<typeof conversationsApi.getBoardPost>

  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.conversations.clear()
    getBoardPost = vi.spyOn(conversationsApi, "getBoardPost")
  })

  it("costs one card, and the list is left alone", async () => {
    getBoardPost.mockImplementation(async (_ws, id) => card(id, 1))
    const { hear, listFetch } = connect({ boardOpen: true })
    await hear("conv_new", 1)
    await hear("conv_new", 1)
    await vi.waitFor(async () => expect(await onTheBoard()).toEqual(["conv_new"]))
    expect(getBoardPost).toHaveBeenCalledTimes(1)
    expect(listFetch).not.toHaveBeenCalled()
  })

  it("asks again when the conversation changed while its card was loading", async () => {
    let answer: (post: BoardPost) => void = () => {}
    getBoardPost
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockImplementation(async (_ws, id) => card(id, 2))
    const { hear } = connect({ boardOpen: true })
    await hear("conv_new", 1)
    await vi.waitFor(() => expect(getBoardPost).toHaveBeenCalledTimes(1))
    await hear("conv_new", 2)
    answer(card("conv_new", 1))
    await vi.waitFor(async () =>
      expect((await db.conversations.get([WS, "conv_new"]))?.conversation.updatedAt).toBe(at(2))
    )
    expect(getBoardPost).toHaveBeenCalledTimes(2)
  })

  it("does not bring back a conversation that was emptied while its card was loading", async () => {
    let answer: (post: BoardPost) => void = () => {}
    getBoardPost
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockRejectedValue(new ApiError(404, "NOT_FOUND", "gone"))
    const { hear, listFetch } = connect({ boardOpen: true })
    await hear("conv_new", 1)
    await vi.waitFor(() => expect(getBoardPost).toHaveBeenCalledTimes(1))
    await hear("conv_new", 2, [])
    answer(card("conv_new", 1))
    await vi.waitFor(() => expect(getBoardPost).toHaveBeenCalledTimes(2))
    await getBoardPost.mock.results[1].value.catch(() => {})
    expect(await onTheBoard()).toEqual([])
    expect(listFetch).not.toHaveBeenCalled()
  })

  it("leaves out a conversation the Board never lists", async () => {
    getBoardPost.mockImplementation(async (_ws, id) =>
      card(id, 1, id === "conv_aside" ? ({ rootStreamType: "aside" } as unknown as Partial<BoardPost>) : {})
    )
    const { hear } = connect({ boardOpen: true })
    await hear("conv_aside", 1)
    await hear("conv_new", 1)
    await vi.waitFor(async () => expect(await onTheBoard()).toEqual(["conv_new"]))
  })

  it("falls back to one list refresh when the card cannot be fetched", async () => {
    getBoardPost.mockRejectedValue(new ApiError(500, "ERROR", "down"))
    const { hear, listFetch } = connect({ boardOpen: true })
    await hear("conv_new", 1)
    await vi.waitFor(() => expect(listFetch).toHaveBeenCalledTimes(1))
  })

  it("refreshes the list when the connection drops while the card is loading", async () => {
    getBoardPost.mockImplementation(() => new Promise(() => {}))
    const { hear, disconnect, listFetch } = connect({ boardOpen: true })
    await hear("conv_new", 1)
    await vi.waitFor(() => expect(getBoardPost).toHaveBeenCalledTimes(1))
    disconnect()
    await vi.waitFor(() => expect(listFetch).toHaveBeenCalledTimes(1))
  })

  it("refreshes the list once when many arrive together", async () => {
    getBoardPost.mockImplementation(async (_ws, id) => card(id, 1))
    const { hear, listFetch } = connect({ boardOpen: true })
    await Promise.all(Array.from({ length: 30 }, (_, n) => hear(`conv_${n}`, 1)))
    await vi.waitFor(() => expect(listFetch).toHaveBeenCalledTimes(1))
    expect(getBoardPost.mock.calls.length).toBeLessThanOrEqual(10)
  })

  it("fetches nothing while no Board is open, and forgets the old pages", async () => {
    const { hear, cachedList } = connect({ boardOpen: false })
    await hear("conv_new", 1)
    expect(getBoardPost).not.toHaveBeenCalled()
    expect(cachedList()).toBeUndefined()
  })
})
