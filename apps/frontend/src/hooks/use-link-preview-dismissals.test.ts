import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type { Socket } from "socket.io-client"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import { SocketEventGate } from "@/sync/socket-event-gate"
import { useLinkPreviewDismissal } from "./use-link-preview-dismissals"

const WORKSPACE_ID = "ws_1"

type Listener = (payload: unknown) => void

function createSocket() {
  const listeners = new Map<string, Set<Listener>>()
  const socket = {
    on(event: string, listener: Listener) {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener))
      return socket
    },
    off(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener)
      return socket
    },
  }
  return {
    socket: socket as unknown as Socket,
    emit: (event: string, payload: unknown) => listeners.get(event)?.forEach((listener) => listener(payload)),
  }
}

describe("useLinkPreviewDismissal", () => {
  let gate: SocketEventGate
  let live: ReturnType<typeof createSocket>

  beforeEach(() => {
    live = createSocket()
    gate = new SocketEventGate(WORKSPACE_ID)
    gate.attach(live.socket)
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(live.socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue({
      getLiveEventSource: () => gate,
    } as unknown as ReturnType<typeof syncEngineModule.useOptionalSyncEngine>)
  })

  afterEach(() => {
    gate.dispose()
    vi.restoreAllMocks()
  })

  function mount() {
    const dismissed = { msg_1: [] as string[], msg_2: [] as string[] }
    renderHook(() => {
      useLinkPreviewDismissal("msg_1", (id) => dismissed.msg_1.push(id))
      useLinkPreviewDismissal("msg_2", (id) => dismissed.msg_2.push(id))
    })
    return dismissed
  }

  it("should apply a dismissal that catch-up replays after a reconnect", async () => {
    const dismissed = mount()

    await act(() =>
      gate.dispatch("link_preview:dismissed", { workspaceId: WORKSPACE_ID, messageId: "msg_1", linkPreviewId: "lp_1" })
    )

    expect(dismissed).toEqual({ msg_1: ["lp_1"], msg_2: [] })
  })

  it("should deliver a live dismissal once, to the message it targets", async () => {
    const dismissed = mount()

    await act(async () => {
      live.emit("link_preview:dismissed", { workspaceId: WORKSPACE_ID, messageId: "msg_2", linkPreviewId: "lp_2" })
    })

    expect(dismissed).toEqual({ msg_1: [], msg_2: ["lp_2"] })
  })
})
