import { MemoryRouter, Route, Routes } from "react-router-dom"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, fireEvent, userEvent, waitFor } from "@/test"
import { AttachmentExplorer } from "./attachment-explorer"
import * as attachmentsApiModule from "@/api/attachments"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as preferencesModule from "@/contexts/preferences-context"
import * as unreadCountsModule from "@/hooks/use-unread-counts"
import * as activityCountsModule from "@/hooks/use-activity-counts"

function makeItem(
  overrides: Partial<attachmentsApiModule.AttachmentSearchItem> = {}
): attachmentsApiModule.AttachmentSearchItem {
  return {
    id: "attach_a",
    workspaceId: "ws_1",
    streamId: "str_design",
    messageId: "msg_1",
    uploadedBy: "usr_1",
    filename: "logo.png",
    mimeType: "image/png",
    sizeBytes: 1024,
    storageProvider: "s3",
    storagePath: "ws_1/attach_a/logo.png",
    processingStatus: "completed",
    safetyStatus: "clean",
    createdAt: new Date("2026-05-01T10:00:00.000Z").toISOString() as unknown as Date,
    extraction: null,
    streamSlug: "design",
    streamName: "Design",
    streamType: "channel",
    uploaderSlug: "mira",
    uploaderName: "Mira",
    referenceCount: 0,
    ...overrides,
  } as attachmentsApiModule.AttachmentSearchItem
}

function renderExplorer(initialEntry: string, element = <AttachmentExplorer workspaceId="ws_1" />) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  })
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/w/:workspaceId/*" element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree())
  return { ...view, rerender: () => view.rerender(tree()) }
}

describe("AttachmentExplorer", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([])
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([])
    vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue(undefined)
    vi.spyOn(unreadCountsModule, "useUnreadCounts").mockReturnValue({
      getUnreadCount: () => 0,
    } as unknown as ReturnType<typeof unreadCountsModule.useUnreadCounts>)
    vi.spyOn(activityCountsModule, "useActivityCounts").mockReturnValue({
      getMentionCount: () => 0,
      unreadActivityCount: 0,
    } as unknown as ReturnType<typeof activityCountsModule.useActivityCounts>)
    vi.spyOn(preferencesModule, "usePreferences").mockReturnValue({
      preferences: { dateFormat: "YYYY-MM-DD", timeFormat: "24h", timezone: "UTC" } as never,
    } as unknown as ReturnType<typeof preferencesModule.usePreferences>)
    vi.spyOn(attachmentsApiModule.attachmentsApi, "getDownloadUrl").mockResolvedValue("https://example.test/blob")
  })

  it("renders the dialog and issues a workspace-scoped search when the URL marker is present", async () => {
    const searchSpy = vi
      .spyOn(attachmentsApiModule.attachmentsApi, "search")
      .mockResolvedValue({ items: [makeItem()], nextCursor: null })

    renderExplorer("/w/ws_1?explorer=")

    await waitFor(() => expect(screen.getByTestId("attachment-explorer")).toBeInTheDocument())
    await waitFor(() => expect(searchSpy).toHaveBeenCalled())

    expect(searchSpy.mock.calls[0]).toMatchObject(["ws_1", { limit: 30 }])
    expect(searchSpy.mock.calls[0][1]).not.toHaveProperty("streamIds")

    expect(await screen.findByText("logo.png")).toBeInTheDocument()
  })

  it("forwards a stream scope from the URL into the search request", async () => {
    const searchSpy = vi
      .spyOn(attachmentsApiModule.attachmentsApi, "search")
      .mockResolvedValue({ items: [], nextCursor: null })

    renderExplorer("/w/ws_1?explorer=&streams=str_design")

    await waitFor(() => expect(searchSpy).toHaveBeenCalled())
    expect(searchSpy.mock.calls[0]![1]).toMatchObject({ streamIds: ["str_design"], limit: 30 })
  })

  it("treats a quoted free-text query as exact substring", async () => {
    const searchSpy = vi
      .spyOn(attachmentsApiModule.attachmentsApi, "search")
      .mockResolvedValue({ items: [], nextCursor: null })

    renderExplorer(`/w/ws_1?explorer=&q=${encodeURIComponent('"q2 roadmap"')}`)

    await waitFor(() => expect(searchSpy).toHaveBeenCalled())
    expect(searchSpy.mock.calls[0]![1]).toMatchObject({ queryText: "q2 roadmap", exact: true })
  })

  it("autocorrect-style word replacement substitutes the word, not concatenates it", async () => {
    // Mobile autocorrect (iOS Safari, Android Chrome) replaces the misspelled
    // word in a single input event with `inputType: "insertReplacementText"`,
    // emitted as one onChange that swaps the whole value. Seed the input
    // with "gurl", then fire one change to "girl" — the same shape the
    // browser produces — and assert the local-state contract: the input
    // shows exactly the corrected word, not the concatenated "Guelirl".
    vi.spyOn(attachmentsApiModule.attachmentsApi, "search").mockResolvedValue({ items: [], nextCursor: null })

    renderExplorer("/w/ws_1?explorer=")

    const input = (await screen.findByLabelText("Search attachments")) as HTMLInputElement

    const user = userEvent.setup()
    await user.type(input, "gurl")
    expect(input.value).toBe("gurl")

    fireEvent.change(input, { target: { value: "girl" } })
    expect(input.value).toBe("girl")
  })
})
