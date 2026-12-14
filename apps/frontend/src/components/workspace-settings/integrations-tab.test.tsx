import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import {
  WORKSPACE_PERMISSION_SCOPES,
  type GitHubWorkspaceIntegration,
  type LinearWorkspaceIntegration,
} from "@threahq/types"
import { ApiError } from "@/api/client"
import { storeViewerPermissions } from "@/test/workspace-rows"
import {
  answeredInAnEarlierSession,
  forgetStoredQueryAnswers,
  QueryAnswerPersister,
  storedQueryAnswers,
} from "@/test/stored-query-answers"
import { integrationKeys, integrationsApi, type GitHubIntegrationResponse } from "@/api/integrations"
import { IntegrationsTab } from "./integrations-tab"

function githubInstall(overrides: Partial<GitHubWorkspaceIntegration>): GitHubWorkspaceIntegration {
  return {
    id: "wsint_1",
    workspaceId: "ws_1",
    provider: "github",
    status: "active",
    installedBy: "usr_1",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    accountLogin: "acme",
    installationId: "111",
    accountType: "Organization",
    repositorySelection: "all",
    configurationUrl: "https://github.com/organizations/acme/settings/installations/111",
    permissions: {},
    repositories: [],
    rateLimit: { remaining: null, resetAt: null },
    ...overrides,
  }
}

function linearInstall(organizationName: string): LinearWorkspaceIntegration {
  return {
    id: "wsint_linear",
    workspaceId: "ws_1",
    provider: "linear",
    status: "active",
    installedBy: "usr_1",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    organizationId: "org_1",
    organizationName,
    organizationUrlKey: "acme",
    authorizedUser: null,
    scope: "read",
    rateLimit: { requestsRemaining: null, requestsResetAt: null, complexityRemaining: null, complexityResetAt: null },
  }
}

function renderTab(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <QueryAnswerPersister />
      <MemoryRouter>
        <IntegrationsTab workspaceId="ws_1" />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(forgetStoredQueryAnswers)

describe("IntegrationsTab after a reload", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("renders the stored GitHub and Linear rows before the network answers", async () => {
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    await answeredInAnEarlierSession([
      [integrationKeys.provider("ws_1", "github"), { configured: true, integrations: [githubInstall({})] }],
      [integrationKeys.provider("ws_1", "linear"), { configured: true, integration: linearInstall("Acme Linear") }],
    ])
    vi.spyOn(integrationsApi, "getGithub").mockReturnValue(new Promise(() => {}))
    vi.spyOn(integrationsApi, "getLinear").mockReturnValue(new Promise(() => {}))

    renderTab(new QueryClient())

    expect(await screen.findByRole("list", { name: "GitHub accounts" })).toHaveTextContent("acme")
    expect(screen.getByText(/Connected to Acme Linear/)).toBeInTheDocument()
  })

  it("replaces the stored rows with the background refresh and stores the fresh answer", async () => {
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    await answeredInAnEarlierSession([
      [integrationKeys.provider("ws_1", "github"), { configured: true, integrations: [githubInstall({})] }],
    ])
    let answerGithub: (answer: GitHubIntegrationResponse) => void = () => {}
    vi.spyOn(integrationsApi, "getGithub").mockReturnValue(new Promise((resolve) => (answerGithub = resolve)))
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })

    renderTab(new QueryClient())
    const accounts = await screen.findByRole("list", { name: "GitHub accounts" })
    expect(accounts).toHaveTextContent("acme")

    const fresh = { configured: true, integrations: [githubInstall({ id: "wsint_2", accountLogin: "globex" })] }
    answerGithub(fresh)

    await waitFor(() => expect(screen.getByRole("list", { name: "GitHub accounts" })).toHaveTextContent("globex"))
    expect(screen.queryByText("acme")).not.toBeInTheDocument()
    await waitFor(async () => expect(await storedQueryAnswers()).toContainEqual(fresh))
  })
})

describe("IntegrationsTab GitHub installations", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("disconnects the row whose button was clicked, by its own id", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({
      configured: true,
      integrations: [
        githubInstall({ id: "wsint_org", accountLogin: "acme" }),
        githubInstall({ id: "wsint_user", accountLogin: "kris", accountType: "User" }),
      ],
    })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })
    const disconnect = vi.spyOn(integrationsApi, "disconnect").mockResolvedValue(undefined)
    const user = userEvent.setup()

    renderTab(queryClient)

    await user.click(await screen.findByRole("button", { name: "Actions for kris" }))
    await user.click(await screen.findByRole("menuitem", { name: "Disconnect" }))

    await waitFor(() => expect(disconnect).toHaveBeenCalledWith("ws_1", "wsint_user"))
    expect(disconnect).not.toHaveBeenCalledWith("ws_1", "wsint_org")
  })

  it("renders a failed disconnect inside the row that was acted on", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({
      configured: true,
      integrations: [
        githubInstall({ id: "wsint_org", accountLogin: "acme" }),
        githubInstall({ id: "wsint_user", accountLogin: "kris", accountType: "User" }),
      ],
    })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })
    vi.spyOn(integrationsApi, "disconnect").mockRejectedValue(new Error("GitHub said no"))
    const user = userEvent.setup()

    renderTab(queryClient)

    const secondRow = (await screen.findByText("kris")).closest("li") as HTMLElement
    await user.click(within(secondRow).getByRole("button", { name: "Actions for kris" }))
    await user.click(await screen.findByRole("menuitem", { name: "Disconnect" }))

    await waitFor(() => expect(within(secondRow).getByText("GitHub said no")).toBeInTheDocument())
    const firstRow = screen.getByText("acme").closest("li") as HTMLElement
    expect(within(firstRow).queryByText("GitHub said no")).not.toBeInTheDocument()
  })

  it("refetches after a gone installation, but leaves the row alone on a transient sync failure", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    const getGithub = vi
      .spyOn(integrationsApi, "getGithub")
      .mockResolvedValue({ configured: true, integrations: [githubInstall({ id: "wsint_1", accountLogin: "acme" })] })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })
    vi.spyOn(integrationsApi, "syncGithub").mockRejectedValue(
      new ApiError(502, "GITHUB_SYNC_FAILED", "Failed to sync GitHub repositories")
    )

    renderTab(queryClient)
    await screen.findByText("acme")
    const fetchesBefore = getGithub.mock.calls.length

    await userEvent.click(screen.getByRole("button", { name: /sync repos/i }))

    await waitFor(() => expect(screen.getByText("Failed to sync GitHub repositories")).toBeInTheDocument())
    expect(getGithub.mock.calls.length).toBe(fetchesBefore)

    vi.mocked(integrationsApi.syncGithub).mockRejectedValue(
      new ApiError(409, "GITHUB_INSTALLATION_GONE", "This GitHub installation no longer exists.")
    )
    getGithub.mockResolvedValue({
      configured: true,
      integrations: [githubInstall({ id: "wsint_1", accountLogin: "acme", status: "error" })],
    })

    await userEvent.click(screen.getByRole("button", { name: /sync repos/i }))

    expect(await screen.findByText("Error")).toBeInTheDocument()
    expect(getGithub.mock.calls.length).toBeGreaterThan(fetchesBefore)
  })

  it("shows a synced installation from the sync answer, leaving the other rows as they were", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({
      configured: true,
      integrations: [
        githubInstall({ id: "wsint_org", accountLogin: "acme" }),
        githubInstall({ id: "wsint_user", accountLogin: "kris", accountType: "User" }),
      ],
    })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })
    vi.spyOn(integrationsApi, "syncGithub").mockResolvedValue(
      githubInstall({
        id: "wsint_user",
        accountLogin: "kris",
        accountType: "User",
        repositories: [{ fullName: "kris/dotfiles", private: false }],
      })
    )
    const user = userEvent.setup()

    renderTab(queryClient)
    const secondRow = (await screen.findByText("kris")).closest("li") as HTMLElement
    await user.click(within(secondRow).getByRole("button", { name: /sync repos/i }))

    expect(await within(secondRow).findByText("kris/dotfiles")).toBeInTheDocument()
    expect(screen.getByText("acme")).toBeInTheDocument()
  })
})

describe("IntegrationsTab connect", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("navigates to the install URL the server minted for the provider whose Connect was clicked", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({ configured: true, integrations: [] })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: true, integration: null })
    const getInstallUrl = vi
      .spyOn(integrationsApi, "getInstallUrl")
      .mockResolvedValue("https://linear.app/oauth/authorize?state=s")
    const assign = vi.fn()
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign })
    const user = userEvent.setup()

    renderTab(queryClient)
    await user.click(await screen.findByRole("button", { name: "Connect Linear" }))

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://linear.app/oauth/authorize?state=s"))
    expect(getInstallUrl.mock.calls).toEqual([["ws_1", "linear"]])
  })

  it("shows why connecting could not start in the provider's row", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({ configured: true, integrations: [] })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: true, integration: null })
    vi.spyOn(integrationsApi, "getInstallUrl").mockRejectedValue(
      new ApiError(503, "GITHUB_NOT_CONFIGURED", "GitHub is not set up")
    )
    const user = userEvent.setup()

    renderTab(queryClient)
    const connect = await screen.findByRole("button", { name: "Connect GitHub" })
    await user.click(connect)

    expect(await screen.findByText("GitHub is not set up")).toBeInTheDocument()
    expect(connect).toBeEnabled()
  })
})

describe("IntegrationsTab permissions", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps each provider's purpose and an inactive Connect, with the reason, when this installation can't connect it", async () => {
    const queryClient = new QueryClient()
    await storeViewerPermissions("ws_1", [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    vi.spyOn(integrationsApi, "getGithub").mockResolvedValue({ configured: false, integrations: [] })
    vi.spyOn(integrationsApi, "getLinear").mockResolvedValue({ configured: false, integration: null })
    const user = userEvent.setup()

    renderTab(queryClient)

    const connectGithub = await screen.findByRole("button", { name: "Connect GitHub" })
    const connectLinear = screen.getByRole("button", { name: "Connect Linear" })
    await user.click(connectGithub)
    await user.tab()

    expect({
      github: {
        disabled: connectGithub.getAttribute("aria-disabled"),
        description: connectGithub.getAttribute("aria-describedby"),
        reason: document.getElementById("setting-github-integration-reason")?.textContent,
        purpose: document.getElementById("setting-github-integration-description")?.textContent,
      },
      linear: {
        disabled: connectLinear.getAttribute("aria-disabled"),
        reason: document.getElementById("setting-linear-integration-reason")?.textContent,
        purpose: document.getElementById("setting-linear-integration-description")?.textContent,
      },
      focusMovedOnToLinear: document.activeElement === connectLinear,
      links: screen.queryAllByRole("link").length,
    }).toEqual({
      github: {
        disabled: "true",
        description: "setting-github-integration-description setting-github-integration-reason",
        reason: "The GitHub app isn't set up on this Threa server. Whoever runs the server can set it up.",
        purpose: "Rich previews for GitHub links.",
      },
      linear: {
        disabled: "true",
        reason: "Linear isn't set up on this Threa server. Whoever runs the server can set it up.",
        purpose: "Rich previews for Linear links.",
      },
      focusMovedOnToLinear: true,
      links: 0,
    })
  })
})
