import type { ReactNode } from "react"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { MemoryRouter, useNavigate } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import * as authModule from "@/auth"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { useLastBoardHref, useLastLocation, usePersistLastLocation, resetColdLaunchForTests } from "./use-last-location"
import { setLastLocation, getLastLocation } from "@/lib/last-location"
import type { CachedStream } from "@/db"

const USER = "usr_1"
const WS = "ws_1"

function stream(id: string, updatedAt = "2026-01-01T00:00:00.000Z"): CachedStream {
  return { id, updatedAt } as unknown as CachedStream
}

function setup({ streams = [] }: { streams?: CachedStream[] }) {
  vi.spyOn(authModule, "useAuth").mockReturnValue({ user: { id: USER } } as unknown as ReturnType<
    typeof authModule.useAuth
  >)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(streams)
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  resetColdLaunchForTests()
})

describe("useLastLocation — stream arm", () => {
  it("redirects to the stored stream when it still exists", () => {
    setup({ streams: [stream("stream_a")] })
    setLastLocation(USER, WS, { surface: "stream", streamId: "stream_a", board: null })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current).toMatchObject({ redirectStreamId: "stream_a", boardHref: null })
  })

  it("falls back to the most-recent stream WITHOUT evicting the record", () => {
    setup({
      streams: [stream("stream_old", "2026-01-01T00:00:00.000Z"), stream("stream_new", "2026-02-01T00:00:00.000Z")],
    })
    setLastLocation(USER, WS, { surface: "stream", streamId: "stream_gone", board: null })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current.redirectStreamId).toBe("stream_new")
    expect(getLastLocation(USER, WS)).toMatchObject({ streamId: "stream_gone" })
  })

  it("never falls back into an archived stream, even when it is the most recent", () => {
    const archived = {
      ...stream("stream_archived", "2026-03-01T00:00:00.000Z"),
      archivedAt: "2026-03-01T00:00:00.000Z",
    } as CachedStream
    setup({ streams: [archived, stream("stream_active", "2026-01-01T00:00:00.000Z")] })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current.redirectStreamId).toBe("stream_active")
  })

  it("never lands in an aside, even when it is the most recent stream or the stored pointer", () => {
    const aside = { ...stream("stream_aside", "2026-04-01T00:00:00.000Z"), type: StreamTypes.ASIDE } as CachedStream
    setup({ streams: [aside, stream("stream_active", "2026-01-01T00:00:00.000Z")] })
    expect(renderHook(() => useLastLocation(WS)).result.current.redirectStreamId).toBe("stream_active")
    setLastLocation(USER, WS, { surface: "stream", streamId: "stream_aside", board: null })
    expect(renderHook(() => useLastLocation(WS)).result.current.redirectStreamId).toBe("stream_active")
  })
})

describe("useLastLocation — board arm", () => {
  it("builds the board href from a stored board record, sweeping stale scope", () => {
    setup({ streams: [stream("stream_a")] })
    setLastLocation(USER, WS, {
      surface: "board",
      streamId: "stream_a",
      board: { search: "?lens=mine&in=stream_a,stream_gone" },
    })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current).toMatchObject({
      boardHref: "/w/ws_1/board?lens=mine&in=stream_a",
      redirectStreamId: null,
    })
  })
})

describe("useLastBoardHref", () => {
  it("should point at the bare board when no board location is stored", () => {
    setup({ streams: [stream("stream_a")] })
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation(
      (_ws, select) => select([stream("stream_a")]) as never
    )
    expect(renderHook(() => useLastBoardHref(WS), { wrapper: routerAt("/w/ws_1/s/stream_a") }).result.current).toBe(
      "/w/ws_1/board"
    )
  })

  it("should point at the last board location, sweeping scope for streams that no longer exist", () => {
    setup({ streams: [stream("stream_a")] })
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation(
      (_ws, select) => select([stream("stream_a")]) as never
    )
    setLastLocation(USER, WS, {
      surface: "stream",
      streamId: "stream_a",
      board: { search: "?lens=mine&in=stream_a,stream_gone" },
    })
    expect(renderHook(() => useLastBoardHref(WS), { wrapper: routerAt("/w/ws_1/s/stream_a") }).result.current).toBe(
      "/w/ws_1/board?lens=mine&in=stream_a"
    )
  })

  it("should point at the filters just picked on the board, not the ones stored before", () => {
    setup({ streams: [stream("stream_a")] })
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation(
      (_ws, select) => select([stream("stream_a")]) as never
    )
    const { result } = renderHook(
      () => {
        usePersistLastLocation(WS)
        return { href: useLastBoardHref(WS), navigate: useNavigate() }
      },
      { wrapper: routerAt("/w/ws_1/board?lens=mine") }
    )

    act(() => result.current.navigate("/w/ws_1/board?lens=all&in=stream_a"))

    expect(result.current.href).toBe("/w/ws_1/board?lens=all&in=stream_a")
  })
})

describe("useLastLocation — exact arm", () => {
  it("restores a fresh exact path verbatim, panel and all", () => {
    setup({ streams: [stream("stream_a")] })
    setLastLocation(USER, WS, {
      surface: "board",
      streamId: "stream_a",
      board: { search: "?lens=mine" },
      exact: { path: "/w/ws_1/board?lens=mine&panel=conv:conv_1", at: Date.now() - 60_000 },
    })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current).toMatchObject({
      exactPath: "/w/ws_1/board?lens=mine&panel=conv:conv_1",
      redirectStreamId: null,
      boardHref: null,
    })
  })

  it("serves the exact arm only on a cold launch, never after in-app navigation", () => {
    setup({ streams: [stream("stream_a")] })
    renderHook(() => usePersistLastLocation(WS), { wrapper: routerAt("/w/ws_1/s/stream_a") })
    const { result } = renderHook(() => useLastLocation(WS))
    expect(result.current).toMatchObject({ exactPath: null, redirectStreamId: "stream_a" })
  })

  it("ignores an exact path from another workspace or the bare index", () => {
    setup({ streams: [stream("stream_a")] })
    setLastLocation(USER, WS, {
      surface: "stream",
      streamId: "stream_a",
      board: null,
      exact: { path: "/w/ws_OTHER/s/stream_x", at: Date.now() },
    })
    expect(renderHook(() => useLastLocation(WS)).result.current.exactPath).toBeNull()

    setLastLocation(USER, WS, {
      surface: "stream",
      streamId: "stream_a",
      board: null,
      exact: { path: "/w/ws_1/?m=evt_1", at: Date.now() },
    })
    expect(renderHook(() => useLastLocation(WS)).result.current.exactPath).toBeNull()
  })
})

function routerAt(entry: string) {
  return ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
}

describe("usePersistLastLocation", () => {
  beforeEach(() => {
    vi.spyOn(authModule, "useAuth").mockReturnValue({ user: { id: USER } } as unknown as ReturnType<
      typeof authModule.useAuth
    >)
  })

  it("never records an open settings window as part of the place to return to", () => {
    const exactAt = (entry: string) => {
      renderHook(() => usePersistLastLocation(WS), { wrapper: routerAt(entry) })
      return getLastLocation(USER, WS)?.exact?.path
    }

    expect([
      exactAt("/w/ws_1/s/stream_a?stream-settings=members&sid=stream_a"),
      exactAt("/w/ws_1/board?lens=mine&settings=appearance&setting=theme"),
      exactAt("/w/ws_1/s/stream_a?ws-settings=users&panel=stream_b"),
    ]).toEqual(["/w/ws_1/s/stream_a", "/w/ws_1/board?lens=mine", "/w/ws_1/s/stream_a?panel=stream_b"])
  })

  it("should not record a path when it is the index, a delegations redirect or a memos redirect", () => {
    for (const entry of ["/w/ws_1", "/w/ws_1/delegations/dlg_1", "/w/ws_1/memos/memo_1"]) {
      renderHook(() => usePersistLastLocation(WS), { wrapper: routerAt(entry) })
    }

    expect(getLastLocation(USER, WS)).toBeNull()
  })

  it("re-asserts this tab's own page on backgrounding, not a foreign tab's record", () => {
    renderHook(() => usePersistLastLocation(WS), { wrapper: routerAt("/w/ws_1/s/stream_a") })
    setLastLocation(USER, WS, {
      surface: "stream",
      streamId: "stream_b",
      board: null,
      exact: { path: "/w/ws_1/s/stream_b", at: Date.now() - 60_000 },
    })

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    document.dispatchEvent(new Event("visibilitychange"))

    expect(getLastLocation(USER, WS)).toMatchObject({
      streamId: "stream_a",
      exact: { path: "/w/ws_1/s/stream_a", at: expect.any(Number) },
    })
  })
})
