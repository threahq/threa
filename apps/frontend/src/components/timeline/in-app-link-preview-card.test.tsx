import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { linkPreviewsApi } from "@/api"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { InAppLinkPreviewCard } from "./in-app-link-preview-card"
import type { InAppLinkPreviewData, LinkPreviewSummary } from "@threahq/types"

const mockResolveInAppLink = vi.fn<typeof linkPreviewsApi.resolveInAppLink>()

function makePreview(overrides: Partial<LinkPreviewSummary> = {}): LinkPreviewSummary {
  return {
    id: "preview_1",
    url: "https://app.threa.io/w/ws_123/s/stream_1",
    position: 0,
    title: null,
    description: null,
    siteName: null,
    faviconUrl: null,
    imageUrl: null,
    contentType: "stream_link",
    ...overrides,
  }
}

describe("InAppLinkPreviewCard", () => {
  const workspaceId = "ws_123"

  beforeEach(() => {
    vi.restoreAllMocks()
    mockResolveInAppLink.mockReset()
    vi.spyOn(linkPreviewsApi, "resolveInAppLink").mockImplementation((...args) => mockResolveInAppLink(...args))
  })

  function renderWith(data: InAppLinkPreviewData, preview: LinkPreviewSummary) {
    mockResolveInAppLink.mockResolvedValue(data)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <InAppLinkPreviewCard preview={preview} workspaceId={workspaceId} />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  it("renders a full-access message link with author and stream", async () => {
    renderWith(
      {
        kind: "message",
        accessTier: "full",
        deleted: false,
        streamName: "general",
        authorName: "Test User",
        contentPreview: "Hello from preview 🎉",
      },
      makePreview({ contentType: "message_link", url: "not a valid url" })
    )

    await waitFor(() => {
      expect(screen.getByText("Test User")).toBeInTheDocument()
      expect(screen.getByText("#general")).toBeInTheDocument()
    })
    expect(screen.getByText("Hello from preview", { exact: false })).toBeInTheDocument()
    expect(screen.getByRole("img", { name: "🎉" })).toBeInTheDocument()
  })

  it("shows a minimal card for a private conversation without leaking content", async () => {
    renderWith(
      { kind: "conversation", accessTier: "private" },
      makePreview({ contentType: "conversation_link", url: "https://app.threa.io/w/ws_123/board?panel=conv:conv_1" })
    )

    await waitFor(() => expect(screen.getByText("Private conversation")).toBeInTheDocument())
    expect(screen.queryByText("Auth redesign")).not.toBeInTheDocument()
  })

  it("renders a full-access delegation link with title, status pill, claimer, and stream deep-link", async () => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
      { id: "stream_src", type: "channel", slug: "eng", displayName: null },
    ] as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)

    renderWith(
      {
        kind: "delegation",
        accessTier: "full",
        delegationId: "dlg_1",
        title: "Add rate limiting to the webhook",
        status: "running",
        claimedByLabel: "Kris's MacBook / Claude Code",
        streamId: "stream_src",
        createdEventId: "evt_created",
      },
      makePreview({ contentType: "delegation_link", url: "https://app.threa.io/w/ws_123/delegations/dlg_1" })
    )

    await waitFor(() => expect(screen.getByText("Add rate limiting to the webhook")).toBeInTheDocument())
    expect(screen.getByText("Kris's MacBook / Claude Code")).toBeInTheDocument()
    // Status pill carries the shared in-flight color (delegationStatusPillClass).
    expect(screen.getByText("Running")).toHaveClass("text-amber-600")
    expect(screen.getByText("#eng")).toBeInTheDocument()
    // Whole card links straight to the card's timeline row, not the redirect route.
    expect(screen.getByRole("link")).toHaveAttribute("href", "/w/ws_123/s/stream_src?m=evt_created")
  })

  it("shows a minimal card for a private delegation without leaking the title", async () => {
    renderWith(
      { kind: "delegation", accessTier: "private" },
      makePreview({ contentType: "delegation_link", url: "https://app.threa.io/w/ws_123/delegations/dlg_1" })
    )

    await waitFor(() => expect(screen.getByText("Private delegation")).toBeInTheDocument())
    expect(screen.queryByText("Add rate limiting to the webhook")).not.toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })

  it("renders synchronously from baked inAppData without an async resolve", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <InAppLinkPreviewCard
            preview={makePreview({
              contentType: "message_link",
              url: "not a valid url",
              inAppData: {
                kind: "message",
                accessTier: "full",
                deleted: false,
                streamName: "general",
                authorName: "Baked Author",
                contentPreview: "Baked snippet",
              },
            })}
            workspaceId={workspaceId}
          />
        </MemoryRouter>
      </QueryClientProvider>
    )

    // Content is present on first paint (no waitFor) and the resolve endpoint is never hit.
    expect(screen.getByText("Baked Author")).toBeInTheDocument()
    expect(screen.getByText("Baked snippet")).toBeInTheDocument()
    expect(mockResolveInAppLink).not.toHaveBeenCalled()
  })
})
