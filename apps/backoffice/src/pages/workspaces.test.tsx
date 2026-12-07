import { describe, it, expect, afterEach, vi } from "vitest"
import { render, screen, cleanup, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { WorkspacesPage } from "./workspaces"
import type { WorkspaceSummary } from "@/api/backoffice"

function summary(id: string, name: string, iconKey: string | null): WorkspaceSummary {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    region: "local",
    tier: "full",
    createdByWorkosUserId: "user_01",
    workosOrganizationId: null,
    iconKey,
    memberCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
}

function installFetch(workspaces: WorkspaceSummary[], { configPending = false } = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/api/backoffice/config")) {
        if (configPending) return new Promise<Response>(() => {})
        return json({ config: { workspaceAppBaseUrl: "https://app.example.com", workosEnvironmentId: null } })
      }
      if (url.includes("/api/backoffice/workspaces")) return json({ workspaces })
      throw new Error(`unexpected fetch: ${url}`)
    })
  )
}

describe("WorkspacesPage", () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  function renderPage() {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <WorkspacesPage />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  it("should show the icon from the app host when a workspace has one, and its initial when it has none", async () => {
    installFetch([
      summary("ws_icon", "Acme", "avatars/ws_icon/workspace/1700000000000"),
      summary("ws_plain", "Beta", null),
    ])
    renderPage()

    const acme = await screen.findByRole("link", { name: /Acme/ })
    await waitFor(() =>
      expect(acme.querySelector("img")).toHaveAttribute(
        "src",
        "https://app.example.com/api/workspaces/ws_icon/icon/1700000000000.64.webp"
      )
    )
    const beta = screen.getByRole("link", { name: /Beta/ })
    expect({ image: beta.querySelector("img"), initial: beta.querySelector("[aria-hidden]")?.textContent }).toEqual({
      image: null,
      initial: "B",
    })
  })

  it("should leave a keyed workspace's slot empty when the config is still loading", async () => {
    installFetch([summary("ws_icon", "Acme", "avatars/ws_icon/workspace/1700000000000")], { configPending: true })
    renderPage()

    const acme = await screen.findByRole("link", { name: /Acme/ })
    expect({ image: acme.querySelector("img"), initial: acme.querySelector("[aria-hidden]")?.textContent }).toEqual({
      image: null,
      initial: "",
    })
  })
})
