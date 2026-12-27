import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { render, screen, waitFor, within } from "@/test"
import { LabelDetailPage } from "./label-detail"
import { ServicesProvider, SidebarProvider, type LabelService, PanelProvider } from "@/contexts"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { docsApi } from "@/api/docs"
import type { CachedLabel } from "@/hooks"
import type { CachedStream } from "@/stores/workspace-store"

const WS = "ws_1"
const LABEL_ID = "label_1"

function label(overrides: Partial<CachedLabel> = {}): CachedLabel {
  return {
    id: LABEL_ID,
    workspaceId: WS,
    creatorUserId: "user_me",
    name: "Reading list",
    slug: "reading-list",
    color: "#3A91C7",
    emoji: "📚",
    description: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    _cachedAt: 0,
    ...overrides,
  }
}

function stream(
  id: string,
  displayName: string,
  createdAt: string,
  overrides: Partial<CachedStream> = {}
): CachedStream {
  return {
    id,
    workspaceId: WS,
    type: "scratchpad",
    displayName,
    slug: null,
    description: null,
    visibility: "private",
    parentStreamId: null,
    parentMessageId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_me",
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    lastMessagePreview: null,
    _cachedAt: 0,
    ...overrides,
  }
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ServicesProvider services={{ labels: {} as unknown as LabelService }}>
        <SidebarProvider>
          <MemoryRouter initialEntries={[`/w/${WS}/labels/${LABEL_ID}`]}>
            <PanelProvider>
              <Routes>
                <Route path="/w/:workspaceId/labels/:labelId" element={<LabelDetailPage />} />
              </Routes>
            </PanelProvider>
          </MemoryRouter>
        </SidebarProvider>
      </ServicesProvider>
    </QueryClientProvider>
  )
}

describe("LabelDetailPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: null,
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    vi.spyOn(hooksModule, "useLabelsSync").mockReturnValue({ isFetched: true } as unknown as ReturnType<
      typeof hooksModule.useLabelsSync
    >)
    vi.spyOn(hooksModule, "useWorkspaceUserId").mockReturnValue("user_me")
    vi.spyOn(docsApi, "list").mockResolvedValue({ docs: [] })
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
      [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
    )
    vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue(
      [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceDmPeers>
    )
    vi.spyOn(workspaceStoreModule, "useWorkspaceLabels").mockReturnValue([label()] as unknown as ReturnType<
      typeof workspaceStoreModule.useWorkspaceLabels
    >)
  })

  it("lists the streams in the label, newest activity first, with a count", () => {
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([
      stream("stream_new", "Newer note", "2026-03-01T00:00:00.000Z"),
      stream("stream_old", "Older note", "2026-01-01T00:00:00.000Z"),
    ])

    renderPage()

    expect(screen.getByRole("heading", { name: "Reading list", level: 2 })).toBeInTheDocument()
    const links = screen.getAllByRole("link", { name: /note/ })
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`/w/${WS}/s/stream_new`, `/w/${WS}/s/stream_old`])
    expect(screen.getByText("2 streams")).toBeInTheDocument()
  })

  it("lists docs in their own section with their own count", async () => {
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([
      stream("stream_doc", "Launch plan", "2026-03-01T00:00:00.000Z", { type: "doc" }),
      stream("stream_pad", "Launch chat", "2026-01-01T00:00:00.000Z"),
    ])

    renderPage()
    await screen.findByRole("link", { name: /Launch plan/ })

    const linksUnder = (heading: string) => {
      const section = screen.getByRole("heading", { name: heading }).closest("section")!
      return within(section)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"))
    }
    expect({ streams: linksUnder("Streams"), docs: linksUnder("Docs") }).toEqual({
      streams: [`/w/${WS}/s/stream_pad`],
      docs: [`/w/${WS}/s/stream_doc`],
    })
    expect(screen.getByText("1 stream")).toBeInTheDocument()
    expect(screen.getByText("1 doc")).toBeInTheDocument()
  })

  it("omits the streams section when the label only holds docs", async () => {
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([
      stream("stream_doc", "Launch plan", "2026-03-01T00:00:00.000Z", { type: "doc" }),
    ])

    renderPage()

    expect(await screen.findByRole("link", { name: /Launch plan/ })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "Streams" })).not.toBeInTheDocument()
    expect(screen.queryByText(/Nothing here yet/)).not.toBeInTheDocument()
  })

  it("orders docs by last edit and names the latest editor", async () => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
      { id: "user_ada", name: "Ada" },
      { id: "user_bo", name: "Bo" },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([
      stream("stream_untouched", "Untouched doc", "2026-03-01T00:00:00.000Z", { type: "doc" }),
      stream("stream_edited", "Edited doc", "2026-01-01T00:00:00.000Z", { type: "doc" }),
    ])
    const listed = { displayName: null, parentStreamId: null }
    vi.spyOn(docsApi, "list").mockResolvedValue({
      docs: [
        {
          ...listed,
          id: "stream_edited",
          createdAt: "2026-01-01T00:00:00.000Z",
          lastEditedAt: "2026-04-02T00:00:00.000Z",
          editors: [
            { actorId: "user_bo", actorType: "user", lastEditedAt: "2026-04-02T00:00:00.000Z" },
            { actorId: "user_ada", actorType: "user", lastEditedAt: "2026-04-01T00:00:00.000Z" },
          ],
        },
        {
          ...listed,
          id: "stream_untouched",
          createdAt: "2026-03-01T00:00:00.000Z",
          lastEditedAt: null,
          editors: [],
        },
        { ...listed, id: "stream_other", createdAt: "2026-03-01T00:00:00.000Z", lastEditedAt: null, editors: [] },
      ],
    })

    renderPage()

    const links = await screen.findAllByRole("link", { name: /doc/ })
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/w/${WS}/s/stream_edited`,
      `/w/${WS}/s/stream_untouched`,
    ])
    expect(within(links[0]).getByText("Edited by Bo")).toBeInTheDocument()
    expect(within(links[1]).getByText("Created")).toBeInTheDocument()
  })

  it("keeps docs reachable, without a misleading time, when their edit times can't load", async () => {
    vi.spyOn(docsApi, "list").mockRejectedValue(new Error("offline"))
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([
      stream("stream_doc", "Launch plan", "2026-03-01T00:00:00.000Z", { type: "doc" }),
    ])

    renderPage()

    const link = await screen.findByRole("link", { name: "Launch plan" })
    await waitFor(() => expect(link.querySelector("time")).toBeNull())
  })

  it("shows a not-found state when the label is unknown or archived and the fetch has settled", () => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceLabels").mockReturnValue(
      [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceLabels>
    )
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([])

    renderPage()

    expect(screen.getByText("Label not found")).toBeInTheDocument()
  })

  it("does not flash not-found while the labels fetch is still settling (cold deep-link)", () => {
    vi.spyOn(hooksModule, "useLabelsSync").mockReturnValue({ isFetched: false } as unknown as ReturnType<
      typeof hooksModule.useLabelsSync
    >)
    vi.spyOn(workspaceStoreModule, "useWorkspaceLabels").mockReturnValue(
      [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceLabels>
    )
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([])

    renderPage()

    expect(screen.queryByText("Label not found")).not.toBeInTheDocument()
    expect(screen.queryByText("Nothing here yet")).not.toBeInTheDocument()
  })

  it("hides the edit affordance from non-creators", () => {
    vi.spyOn(hooksModule, "useWorkspaceUserId").mockReturnValue("someone_else")
    vi.spyOn(hooksModule, "useLabelStreams").mockReturnValue([])

    renderPage()

    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
  })
})
