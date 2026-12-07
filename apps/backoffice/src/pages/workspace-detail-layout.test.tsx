import { describe, it, expect, afterEach, vi } from "vitest"
import { render, screen, cleanup, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { WorkspaceDetailLayout } from "./workspace-detail-layout"
import type { WorkspaceDetail } from "@/api/backoffice"

function detail(iconKey: string | null): WorkspaceDetail {
  return {
    id: "ws_abc",
    name: "Acme",
    slug: "acme",
    region: "local",
    tier: "full",
    createdByWorkosUserId: "user_01",
    workosOrganizationId: null,
    iconKey,
    memberCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    owner: { workosUserId: "user_01", email: null, name: null },
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
}

function renderLayout(workspace: WorkspaceDetail) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/api/backoffice/config")) {
        return json({ config: { workspaceAppBaseUrl: "https://app.example.com", workosEnvironmentId: null } })
      }
      if (url.includes("/api/backoffice/workspaces/ws_abc")) return json({ workspace })
      throw new Error(`unexpected fetch: ${url}`)
    })
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/workspaces/ws_abc"]}>
        <Routes>
          <Route path="/workspaces/:id" element={<WorkspaceDetailLayout />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("WorkspaceDetailLayout", () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it("should show the icon from the app host in the header when the workspace has one", async () => {
    renderLayout(detail("avatars/ws_abc/workspace/1700000000000"))
    const heading = await screen.findByRole("heading", { name: "Acme" })
    await waitFor(() =>
      expect(heading.querySelector("img")).toHaveAttribute(
        "src",
        "https://app.example.com/api/workspaces/ws_abc/icon/1700000000000.256.webp"
      )
    )
  })

  it("should show the workspace initial in the header when the workspace has no icon", async () => {
    renderLayout(detail(null))
    const heading = await screen.findByRole("heading", { name: "Acme" })
    expect({
      image: heading.querySelector("img"),
      initial: heading.querySelector("[aria-hidden]")?.textContent,
    }).toEqual({ image: null, initial: "A" })
  })
})
