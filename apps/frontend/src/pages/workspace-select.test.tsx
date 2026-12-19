import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, userEvent } from "@/test"
import { stubImageLoading } from "@/test/image"
import { WorkspaceSelectPage } from "./workspace-select"
import type { Workspace } from "@threahq/types"
import * as accountsModule from "@/api/accounts"
import * as authModule from "@/auth"
import * as hooksModule from "@/hooks"

const mockUseAuth = vi.fn()
const mockUseWorkspaces = vi.fn()
const mockUseCreateWorkspace = vi.fn()
const mockUseAcceptInvitation = vi.fn()

function WorkspaceRouteProbe() {
  const { workspaceId } = useParams()
  return <div data-testid="workspace-route">{workspaceId}</div>
}

function makeWorkspace(id: string, name: string): Workspace {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    tier: "full",
    createdBy: "user_1",
    iconKey: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/workspaces"]}>
        <Routes>
          <Route path="/workspaces" element={<WorkspaceSelectPage />} />
          <Route path="/w/:workspaceId" element={<WorkspaceRouteProbe />} />
          <Route path="/w/:workspaceId/setup" element={<div data-testid="setup-route">setup</div>} />
          <Route path="/login" element={<div data-testid="login-route">login</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("WorkspaceSelectPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(authModule, "useAuth").mockImplementation(() => mockUseAuth() as ReturnType<typeof authModule.useAuth>)
    vi.spyOn(hooksModule, "useWorkspaces").mockImplementation(
      () => mockUseWorkspaces() as ReturnType<typeof hooksModule.useWorkspaces>
    )
    vi.spyOn(hooksModule, "useCreateWorkspace").mockImplementation(
      () => mockUseCreateWorkspace() as ReturnType<typeof hooksModule.useCreateWorkspace>
    )
    vi.spyOn(hooksModule, "useAcceptInvitation").mockImplementation(
      () => mockUseAcceptInvitation() as ReturnType<typeof hooksModule.useAcceptInvitation>
    )
    vi.spyOn(hooksModule, "useRegions").mockReturnValue({
      data: undefined,
      isLoading: false,
    } as ReturnType<typeof hooksModule.useRegions>)

    mockUseAuth.mockReset()
    mockUseWorkspaces.mockReset()
    mockUseCreateWorkspace.mockReset()
    mockUseAcceptInvitation.mockReset()

    mockUseAuth.mockReturnValue({
      user: {
        id: "user_1",
        email: "kris@example.com",
        name: "Kris",
        workosUserId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      loading: false,
      error: null,
    })

    mockUseCreateWorkspace.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
      error: null,
    })

    mockUseAcceptInvitation.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    })
    stubImageLoading()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("should redirect to the only workspace when user has one workspace", async () => {
    mockUseWorkspaces.mockReturnValue({
      workspaces: [makeWorkspace("workspace_1", "Solo")],
      pendingInvitations: [],
      isLoading: false,
      error: null,
    })

    renderPage()

    expect(await screen.findByTestId("workspace-route")).toHaveTextContent("workspace_1")
  })

  it("should not auto-redirect when there are pending invitations", () => {
    mockUseWorkspaces.mockReturnValue({
      workspaces: [makeWorkspace("workspace_1", "Solo")],
      pendingInvitations: [
        { id: "inv_1", workspaceId: "ws_2", workspaceName: "Invited WS", expiresAt: "2026-12-01T00:00:00.000Z" },
      ],
      isLoading: false,
      error: null,
    })

    renderPage()

    expect(screen.getByText("Select a workspace to continue")).toBeInTheDocument()
    expect(screen.getByText("Invited WS")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Accept" })).toBeInTheDocument()
  })

  it("renders the IDB-cached workspaces instead of a spinner while the list query is still loading", () => {
    mockUseWorkspaces.mockReturnValue({
      workspaces: undefined,
      cachedWorkspaces: [makeWorkspace("workspace_1", "Alpha"), makeWorkspace("workspace_2", "Beta")],
      pendingInvitations: [],
      isLoading: true,
      error: null,
    })

    renderPage()

    expect(screen.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/w/workspace_1")
    expect(screen.getByRole("link", { name: "Beta" })).toHaveAttribute("href", "/w/workspace_2")
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument()
  })

  it("does not auto-redirect off a single cached workspace until the list is authoritative", async () => {
    mockUseWorkspaces.mockReturnValue({
      workspaces: undefined,
      cachedWorkspaces: [makeWorkspace("workspace_solo", "Solo")],
      pendingInvitations: [],
      isLoading: true,
      error: null,
    })

    renderPage()

    expect(await screen.findByRole("link", { name: "Solo" })).toHaveAttribute("href", "/w/workspace_solo")
    expect(screen.queryByTestId("workspace-route")).not.toBeInTheDocument()
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument()
  })

  it("should offer a retry and keep logout available when the workspace list fails without cached data", async () => {
    const refetch = vi.fn()
    mockUseWorkspaces.mockReturnValue({
      cachedWorkspaces: [],
      pendingInvitations: [],
      isLoading: false,
      error: new Error("network down"),
      refetch,
    })

    renderPage()

    expect(screen.getByRole("status")).toHaveTextContent("Threa may be temporarily unavailable.")
    expect(screen.getByRole("button", { name: "Log out" })).toBeEnabled()
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it("should keep logout available while retrying a failed workspace request", () => {
    mockUseWorkspaces.mockReturnValue({
      cachedWorkspaces: [],
      pendingInvitations: [],
      isLoading: true,
      isFetching: true,
      errorUpdatedAt: 1,
    })

    renderPage()

    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Log out" })).toBeEnabled()
  })

  it("should show a pending retry instead of an empty account when a workspace request pauses offline", () => {
    mockUseWorkspaces.mockReturnValue({
      cachedWorkspaces: [],
      pendingInvitations: [],
      isPaused: true,
    })

    renderPage()

    expect(screen.getByRole("status")).toHaveTextContent("We’ll try again when you reconnect.")
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
  })

  it("keeps showing the cached list when revalidation errors instead of blanking to the error screen", () => {
    mockUseWorkspaces.mockReturnValue({
      workspaces: undefined,
      cachedWorkspaces: [makeWorkspace("workspace_1", "Alpha"), makeWorkspace("workspace_2", "Beta")],
      pendingInvitations: [],
      isLoading: false,
      error: new Error("network down"),
    })

    renderPage()

    expect(screen.getByRole("link", { name: "Alpha" })).toBeInTheDocument()
    expect(screen.queryByText("We couldn’t load your workspaces.")).not.toBeInTheDocument()
  })

  it("hides workspace creation and offers logout when the account has nothing to join and cannot create", async () => {
    const logout = vi.fn()
    mockUseAuth.mockReturnValue({
      user: {
        id: "user_1",
        email: "kris@wrong.example",
        name: "Kris",
        workosUserId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      loading: false,
      error: null,
      logout,
    })
    vi.spyOn(accountsModule.accountsApi, "list").mockResolvedValue({
      accounts: [{ id: "workos_1", email: "kris@wrong.example", name: "Kris", state: "active" }],
      maxAccounts: 3,
    })
    mockUseWorkspaces.mockReturnValue({
      workspaces: [],
      cachedWorkspaces: [],
      pendingInvitations: [],
      canCreateWorkspace: false,
      isLoading: false,
      error: null,
    })

    renderPage()

    expect({
      createForm: screen.queryByPlaceholderText("New workspace name"),
      explanation: screen.getByText(/kris@wrong\.example isn.t a member of any workspace/).textContent,
    }).toEqual({
      createForm: null,
      explanation:
        "kris@wrong.example isn't a member of any workspace. Ask a workspace admin for an invite, or log out and sign in with another account.",
    })

    await userEvent.click(screen.getByRole("button", { name: "Log out" }))
    await vi.waitFor(() => expect(logout).toHaveBeenCalledWith())
  })
})
