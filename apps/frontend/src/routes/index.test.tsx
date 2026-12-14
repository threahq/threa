import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { toast } from "sonner"
import type { DelegationSummary } from "@threahq/types"
import {
  DelegationRedirect,
  GoRedirect,
  LegacyMemoRedirect,
  RootRedirect,
  StandaloneLayout,
  WorkspaceHome,
  router,
} from "./index"
import { ApiError, delegationsApi } from "@/api"
import * as useLastLocationModule from "@/hooks/use-last-location"
import * as sidebarContextModule from "@/contexts/sidebar-context"
import { AuthProvider, AccountScopeProvider } from "@/auth"
import { setLastWorkspaceId } from "@/lib/last-workspace"

const mockUseLastLocation = vi.fn()
const mockTogglePinned = vi.fn()

function SearchEcho() {
  const location = useLocation()
  return <div data-testid="search">{location.search}</div>
}

function PathEcho() {
  const location = useLocation()
  return <div data-testid="path">{location.pathname}</div>
}

function PathAndSearchEcho() {
  const location = useLocation()
  return <div data-testid="path">{`${location.pathname}${location.search}`}</div>
}

function makeDelegationSummary(overrides: Partial<DelegationSummary> = {}): DelegationSummary {
  return {
    id: "deleg_1",
    streamId: "stream_1",
    title: "Ship the thing",
    status: "open",
    claimedByLabel: null,
    resultMessageId: null,
    statusNote: null,
    createdEventId: "event_1",
    createdAt: "2026-07-14T00:00:00.000Z",
    statusChangedAt: "2026-07-14T00:00:00.000Z",
    ...overrides,
  }
}

describe("toast host placement", () => {
  it("puts every top-level route under either the standalone layout or the workspace layout", () => {
    const outside = (router.routes[0]?.children ?? []).filter((route) => {
      const element = route.element as { type?: unknown } | null | undefined
      return element?.type !== StandaloneLayout && route.path !== "/w/:workspaceId"
    })
    expect(outside).toEqual([])
  })
})

describe("RootRedirect", () => {
  function renderEntry() {
    return render(
      <AuthProvider>
        <AccountScopeProvider landAt={() => {}}>
          <MemoryRouter initialEntries={["/"]}>
            <Routes>
              <Route path="/" element={<RootRedirect />} />
              <Route path="/w/:workspaceId" element={<PathEcho />} />
              <Route path="/workspaces" element={<PathEcho />} />
            </Routes>
          </MemoryRouter>
        </AccountScopeProvider>
      </AuthProvider>
    )
  }

  function signedInAs(workosUserId: string) {
    localStorage.setItem("threa-active-account", workosUserId)
    localStorage.setItem(
      `threa-account-identity:${workosUserId}`,
      JSON.stringify({ id: workosUserId, email: `${workosUserId}@example.com`, name: workosUserId })
    )
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            status: 200,
            ok: true,
            json: async () => ({ id: workosUserId, email: `${workosUserId}@example.com`, name: workosUserId }),
          }) as unknown as Response
      )
    )
  }

  beforeEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    window.__eagerAuthPromise = undefined
  })

  it("sends a returning user straight to their last workspace", async () => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderEntry()

    expect(await screen.findByTestId("path")).toHaveTextContent("/w/ws_abc")
  })

  it("falls back to the workspace picker when this account has no last workspace", async () => {
    signedInAs("workos_B")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderEntry()

    expect(await screen.findByTestId("path")).toHaveTextContent("/workspaces")
  })
})

describe("GoRedirect", () => {
  function renderGo(path: string) {
    return render(
      <AuthProvider>
        <AccountScopeProvider landAt={() => {}}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/" element={<RootRedirect />} />
              <Route path="/go/*" element={<GoRedirect />} />
              <Route path="/w/:workspaceId/*" element={<PathAndSearchEcho />} />
              <Route path="/workspaces" element={<PathAndSearchEcho />} />
            </Routes>
          </MemoryRouter>
        </AccountScopeProvider>
      </AuthProvider>
    )
  }

  function signedInAs(workosUserId: string) {
    localStorage.setItem("threa-active-account", workosUserId)
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            status: 200,
            ok: true,
            json: async () => ({ id: workosUserId, email: `${workosUserId}@example.com`, name: workosUserId }),
          }) as unknown as Response
      )
    )
  }

  beforeEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    window.__eagerAuthPromise = undefined
  })

  it.each([
    ["/go/memory", "/w/ws_abc/memory"],
    ["/go/settings/notifications", "/w/ws_abc?settings=notifications"],
    ["/go/workspace-settings/bots", "/w/ws_abc?settings=bots"],
  ])("should open %s in the last workspace when the account has one", async (path, landing) => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderGo(path)

    expect((await screen.findByTestId("path")).textContent).toBe(landing)
  })

  it("should take the root landing when the place is not one the app knows", async () => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderGo("/go/nowhere")

    expect(await screen.findByTestId("path")).toHaveTextContent(/^\/w\/ws_abc$/)
  })

  it.each([
    ["/go/memory?workspace=ws_other", "/w/ws_other/memory"],
    ["/go/settings/developer?workspace=ws_other", "/w/ws_other?settings=developer"],
  ])("should open %s in the named workspace instead of the last one", async (path, landing) => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderGo(path)

    expect((await screen.findByTestId("path")).textContent).toBe(landing)
  })

  it("should land on the named workspace's home when the place is not one the app knows", async () => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderGo("/go/nowhere?workspace=ws_other")

    expect((await screen.findByTestId("path")).textContent).toBe("/w/ws_other")
  })

  it("should keep a workspace id with path characters inside the workspace segment", async () => {
    signedInAs("workos_A")
    renderGo("/go/memory?workspace=..%2F..%2Fconnect")

    expect((await screen.findByTestId("path")).textContent).toMatch(/^\/w\/[^/]+\/memory$/)
  })

  it("should treat an empty workspace param as absent", async () => {
    signedInAs("workos_A")
    setLastWorkspaceId("workos_A", "ws_abc")
    renderGo("/go/memory?workspace=")

    expect((await screen.findByTestId("path")).textContent).toBe("/w/ws_abc/memory")
  })
})

describe("WorkspaceHome", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockUseLastLocation.mockReset()
    mockTogglePinned.mockReset()
    vi.spyOn(useLastLocationModule, "useLastLocation").mockImplementation(
      (...args) => mockUseLastLocation(...args) as ReturnType<typeof useLastLocationModule.useLastLocation>
    )
    vi.spyOn(sidebarContextModule, "useSidebar").mockReturnValue({
      state: "expanded",
      togglePinned: mockTogglePinned,
    } as unknown as ReturnType<typeof sidebarContextModule.useSidebar>)

    mockUseLastLocation.mockReturnValue({
      exactPath: null,
      redirectStreamId: "stream_123",
      boardHref: null,
      shouldOpenSidebar: false,
    })
  })

  it("restores a fresh exact path verbatim", async () => {
    mockUseLastLocation.mockReturnValue({
      exactPath: "/w/ws_123/board?lens=mine&panel=conv:c_1",
      redirectStreamId: null,
      boardHref: null,
      shouldOpenSidebar: false,
    })
    render(
      <MemoryRouter initialEntries={["/w/ws_123"]}>
        <Routes>
          <Route path="/w/:workspaceId" element={<WorkspaceHome />} />
          <Route path="/w/:workspaceId/board" element={<PathAndSearchEcho />} />
        </Routes>
      </MemoryRouter>
    )

    expect(await screen.findByTestId("path")).toHaveTextContent("/w/ws_123/board?lens=mine&panel=conv:c_1")
  })

  it("lets index search params win over the exact path", async () => {
    mockUseLastLocation.mockReturnValue({
      exactPath: "/w/ws_123/board?lens=mine",
      redirectStreamId: "stream_123",
      boardHref: null,
      shouldOpenSidebar: false,
    })
    render(
      <MemoryRouter initialEntries={["/w/ws_123?ws-settings=bots"]}>
        <Routes>
          <Route path="/w/:workspaceId" element={<WorkspaceHome />} />
          <Route path="/w/:workspaceId/s/:streamId" element={<SearchEcho />} />
          <Route path="/w/:workspaceId/board" element={<PathAndSearchEcho />} />
        </Routes>
      </MemoryRouter>
    )

    expect(await screen.findByTestId("search")).toHaveTextContent("?ws-settings=bots")
  })

  it("redirects to the board href when the last surface was the board", async () => {
    mockUseLastLocation.mockReturnValue({
      redirectStreamId: null,
      boardHref: "/w/ws_123/board/active?in=stream_x",
      shouldOpenSidebar: false,
    })
    render(
      <MemoryRouter initialEntries={["/w/ws_123"]}>
        <Routes>
          <Route path="/w/:workspaceId" element={<WorkspaceHome />} />
          <Route path="/w/:workspaceId/board/:lens" element={<PathEcho />} />
        </Routes>
      </MemoryRouter>
    )

    expect(await screen.findByTestId("path")).toHaveTextContent("/w/ws_123/board/active")
  })

  it("redirects legacy memo routes into the memory explorer", async () => {
    render(
      <MemoryRouter initialEntries={["/w/ws_123/memos/memo_456?q=launch"]}>
        <Routes>
          <Route path="/w/:workspaceId/memos/:memoId" element={<LegacyMemoRedirect />} />
          <Route path="/w/:workspaceId/memory" element={<SearchEcho />} />
        </Routes>
      </MemoryRouter>
    )

    expect(await screen.findByTestId("search")).toHaveTextContent("?q=launch&memo=memo_456")
  })
})

describe("DelegationRedirect", () => {
  beforeEach(() => vi.restoreAllMocks())

  function renderRedirect() {
    return render(
      <MemoryRouter initialEntries={["/w/ws_123/delegations/deleg_1"]}>
        <Routes>
          <Route path="/w/:workspaceId/delegations/:delegationId" element={<DelegationRedirect />} />
          <Route path="/w/:workspaceId/s/:streamId" element={<PathAndSearchEcho />} />
          <Route path="/w/:workspaceId" element={<PathAndSearchEcho />} />
        </Routes>
      </MemoryRouter>
    )
  }

  it("deep-links to the card event when the delegation has a created event", async () => {
    vi.spyOn(delegationsApi, "get").mockResolvedValue(
      makeDelegationSummary({ streamId: "stream_9", createdEventId: "event_42" })
    )

    renderRedirect()

    expect(await screen.findByTestId("path")).toHaveTextContent("/w/ws_123/s/stream_9?m=event_42")
  })

  it("sends the viewer home with a not-found toast on a 404", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "")
    vi.spyOn(delegationsApi, "get").mockRejectedValue(new ApiError(404, "NOT_FOUND", "nope"))

    renderRedirect()

    expect(await screen.findByTestId("path")).toHaveTextContent("/w/ws_123")
    expect(errorSpy).toHaveBeenCalledWith("Delegation not found or not accessible")
  })
})
