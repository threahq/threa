import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@/test"
import { stubImageLoading } from "@/test/image"
import { ApiError } from "@/api/client"
import { invitationsApi } from "@/api/invitations"
import { JoinPage } from "./join"

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/join/token_1"]}>
        <Routes>
          <Route path="/join/:token" element={<JoinPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("JoinPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    stubImageLoading()
  })
  afterEach(() => vi.unstubAllGlobals())

  it("should render a link with no expiration and no workspace image when the workspace has no icon", async () => {
    vi.spyOn(invitationsApi, "lookupLink").mockResolvedValue({
      workspaceId: "ws_1",
      workspaceName: "Acme",
      workspaceIconKey: null,
      expiresAt: null,
    })
    const { container } = renderPage()
    expect(await screen.findByText("This link does not expire")).toBeInTheDocument()
    expect(container.querySelector("img")).toBeNull()
  })

  it("should show the workspace icon with the heading when the invited workspace has one", async () => {
    vi.spyOn(invitationsApi, "lookupLink").mockResolvedValue({
      workspaceId: "ws_1",
      workspaceName: "Acme",
      workspaceIconKey: "avatars/ws_1/workspace/1700000000000",
      expiresAt: null,
    })
    const { container } = renderPage()
    expect(await screen.findByRole("heading", { name: "You're invited to Acme" })).toBeInTheDocument()
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/workspaces/ws_1/icon/1700000000000.256.webp")
  })

  it("should explain a used legacy link", async () => {
    vi.spyOn(invitationsApi, "lookupLink").mockRejectedValue(
      new ApiError(409, "INVITATION_ALREADY_CLAIMED", "Invitation already claimed")
    )
    renderPage()
    expect(await screen.findByRole("heading", { name: "Invite link already used" })).toBeInTheDocument()
  })

  it("should explain an exhausted link", async () => {
    vi.spyOn(invitationsApi, "lookupLink").mockRejectedValue(
      new ApiError(409, "INVITATION_EXHAUSTED", "Invitation exhausted")
    )
    renderPage()
    expect(await screen.findByRole("heading", { name: "Invitation link is full" })).toBeInTheDocument()
  })
})
