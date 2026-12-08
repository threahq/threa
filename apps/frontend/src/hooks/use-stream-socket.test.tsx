import type { ReactNode } from "react"
import { describe, it, expect, vi, afterEach } from "vitest"
import { renderHook } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import * as contextsModule from "@/contexts"
import * as socketRoomModule from "@/lib/socket-room"
import * as streamSyncModule from "@/sync/stream-sync"
import * as syncEngineModule from "@/sync/sync-engine"
import type { SyncEngine } from "@/sync/sync-engine"
import { useStreamSocket } from "./use-stream-socket"

describe("useStreamSocket", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should register on the sync engine's live event source and not leave the room when unmounting", () => {
    const joined: string[] = []
    const registeredOn: string[] = []
    const emitted: string[] = []
    const socket = {
      connected: true,
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn((event: string) => emitted.push(event)),
    } as unknown as Socket
    const liveEventSource = { on: vi.fn(), off: vi.fn() }
    const syncEngine = {
      getLiveEventSource: () => liveEventSource,
      getLiveWrites: () => undefined,
      backfillStreamGap: vi.fn(),
    } as unknown as SyncEngine

    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(syncEngine)
    vi.spyOn(socketRoomModule, "joinRoomFireAndForget").mockImplementation((_socket, room) => {
      joined.push(room)
    })
    vi.spyOn(streamSyncModule, "registerStreamSocketHandlers").mockImplementation((source) => {
      registeredOn.push(source === liveEventSource ? "live event source" : "raw socket")
      return () => {}
    })

    const queryClient = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { unmount } = renderHook(() => useStreamSocket("ws_1", "stream_1"), { wrapper })
    unmount()

    expect({ joined, registeredOn, emitted }).toEqual({
      joined: ["ws:ws_1:stream:stream_1"],
      registeredOn: ["live event source"],
      emitted: [],
    })
  })
})
