import { MemoryRouter, Route, Routes } from "react-router-dom"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { render, screen, userEvent, spyOnExport } from "@/test"
import { MemoryPage } from "./memory"
import { SidebarProvider, PanelProvider } from "@/contexts"
import * as hooksModule from "@/hooks"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as useMobileModule from "@/hooks/use-mobile"
import * as relativeTimeModule from "@/components/relative-time"
import * as contextsModule from "@/contexts"

const mockUseMemoSearch = vi.fn()
const mockUseMemoDetail = vi.fn()
const mockUseWorkspaceStreams = vi.fn()
const mockUseIsMobile = vi.fn()

const stubMutation = { mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false }

function renderPage(initialEntry = "/w/ws_1/memory?memo=memo_1") {
  return render(
    <SidebarProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PanelProvider>
          <Routes>
            <Route path="/w/:workspaceId/memory" element={<MemoryPage />} />
          </Routes>
        </PanelProvider>
      </MemoryRouter>
    </SidebarProvider>
  )
}

function buildMemo(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "memo_1",
    workspaceId: "ws_1",
    memoType: "message",
    sourceMessageId: "msg_1",
    sourceConversationId: null,
    title: "Launch decision",
    abstract: "Approved launch plan",
    keyPoints: [],
    sourceMessageIds: ["msg_1"],
    participantIds: ["user_1"],
    knowledgeType: "decision",
    tags: [],
    parentMemoId: null,
    status: "active",
    version: 1,
    revisionReason: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    ...overrides,
  }
}

describe("MemoryPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
    vi.spyOn(hooksModule, "useMemoSearch").mockImplementation(
      (...args) => mockUseMemoSearch(...args) as ReturnType<typeof hooksModule.useMemoSearch>
    )
    vi.spyOn(hooksModule, "useMemoDetail").mockImplementation(
      (...args) => mockUseMemoDetail(...args) as ReturnType<typeof hooksModule.useMemoDetail>
    )
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockImplementation(
      (...args) => mockUseWorkspaceStreams(...args) as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
    )
    vi.spyOn(useMobileModule, "useIsMobile").mockImplementation(() => mockUseIsMobile())
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
    vi.spyOn(hooksModule, "useUpdateMemo").mockReturnValue(
      stubMutation as unknown as ReturnType<typeof hooksModule.useUpdateMemo>
    )
    vi.spyOn(hooksModule, "useArchiveMemo").mockReturnValue(
      stubMutation as unknown as ReturnType<typeof hooksModule.useArchiveMemo>
    )
    vi.spyOn(hooksModule, "useUnarchiveMemo").mockReturnValue(
      stubMutation as unknown as ReturnType<typeof hooksModule.useUnarchiveMemo>
    )
    vi.spyOn(hooksModule, "useDeleteMemo").mockReturnValue(
      stubMutation as unknown as ReturnType<typeof hooksModule.useDeleteMemo>
    )

    mockUseWorkspaceStreams.mockReset()
    mockUseMemoSearch.mockReset()
    mockUseMemoDetail.mockReset()
    mockUseIsMobile.mockReset()

    mockUseWorkspaceStreams.mockReturnValue([])
    // Default to desktop layout; individual tests opt into mobile.
    mockUseIsMobile.mockReturnValue(false)
  })

  it("never offers an aside in the stream filter (memory is off there)", async () => {
    mockUseMemoSearch.mockReturnValue({ data: { results: [] }, isFetching: false, refetch: vi.fn() })
    mockUseMemoDetail.mockReturnValue({ data: undefined, isLoading: false, isFetching: false, refetch: vi.fn() })
    mockUseWorkspaceStreams.mockReturnValue([
      { id: "stream_general", type: "channel", slug: "general", displayName: "General", archivedAt: null },
      { id: "stream_aside", type: "aside", slug: null, displayName: "churn number sanity-check", archivedAt: null },
    ])
    renderPage("/w/ws_1/memory")

    await userEvent.click(screen.getByText("All streams"))
    expect(await screen.findByRole("option", { name: "#general" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "churn number sanity-check" })).toBeNull()
  })

  it("manually refreshes the memo list and selected memo", async () => {
    const refetchSearch = vi.fn().mockResolvedValue(undefined)
    const refetchDetail = vi.fn().mockResolvedValue(undefined)

    mockUseMemoSearch.mockReturnValue({
      data: {
        results: [
          {
            memo: {
              id: "memo_1",
              workspaceId: "ws_1",
              memoType: "message",
              sourceMessageId: "msg_1",
              sourceConversationId: null,
              title: "Launch decision",
              abstract: "Approved launch plan",
              keyPoints: [],
              sourceMessageIds: ["msg_1"],
              participantIds: ["user_1"],
              knowledgeType: "decision",
              tags: [],
              parentMemoId: null,
              status: "active",
              version: 1,
              revisionReason: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              archivedAt: null,
            },
            distance: 0,
            sourceStream: null,
            rootStream: null,
          },
        ],
      },
      isLoading: false,
      isFetching: false,
      refetch: refetchSearch,
    })

    mockUseMemoDetail.mockReturnValue({
      data: {
        memo: {
          memo: {
            id: "memo_1",
            workspaceId: "ws_1",
            memoType: "message",
            sourceMessageId: "msg_1",
            sourceConversationId: null,
            title: "Launch decision",
            abstract: "Approved launch plan",
            keyPoints: [],
            sourceMessageIds: ["msg_1"],
            participantIds: ["user_1"],
            knowledgeType: "decision",
            tags: [],
            parentMemoId: null,
            status: "active",
            version: 1,
            revisionReason: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            archivedAt: null,
          },
          distance: 0,
          sourceStream: null,
          rootStream: null,
          sourceMessages: [],
        },
      },
      isLoading: false,
      isFetching: false,
      refetch: refetchDetail,
    })

    renderPage()

    await userEvent.click(screen.getByRole("button", { name: "Refresh" }))

    expect(refetchSearch).toHaveBeenCalledTimes(1)
    expect(refetchDetail).toHaveBeenCalledTimes(1)
  })

  it.each([
    { originWorkspaceId: null, editable: true },
    { originWorkspaceId: "ws_host", editable: false },
  ])(
    "should offer edit and archive only when the memo is not a shared copy (origin $originWorkspaceId)",
    ({ originWorkspaceId, editable }) => {
      const memo = buildMemo({ originWorkspaceId })
      mockUseMemoSearch.mockReturnValue({
        data: { results: [{ memo, distance: 0, sourceStream: null, rootStream: null }] },
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      })
      mockUseMemoDetail.mockReturnValue({
        data: { memo: { memo, distance: 0, sourceStream: null, rootStream: null, sourceMessages: [] } },
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      })

      renderPage()

      expect({
        edit: screen.queryByRole("button", { name: "Edit" }) !== null,
        archive: screen.queryByRole("button", { name: "Archive" }) !== null,
      }).toEqual({ edit: editable, archive: editable })
    }
  )

  describe("acting on the fallback-selected memo", () => {
    const first = buildMemo({ id: "memo_1", title: "Launch decision" })
    const second = buildMemo({ id: "memo_2", title: "Pricing decision" })
    let results = [first, second]

    function tree() {
      return (
        <SidebarProvider>
          <MemoryRouter initialEntries={["/w/ws_1/memory"]}>
            <PanelProvider>
              <Routes>
                <Route path="/w/:workspaceId/memory" element={<MemoryPage />} />
              </Routes>
            </PanelProvider>
          </MemoryRouter>
        </SidebarProvider>
      )
    }

    beforeEach(() => {
      results = [first, second]
      mockUseMemoSearch.mockImplementation(() => ({
        data: { results: results.map((memo) => ({ memo, distance: 0, sourceStream: null, rootStream: null })) },
        isLoading: false,
        isFetching: false,
        refetch: vi.fn(),
      }))
      mockUseMemoDetail.mockImplementation((_workspaceId: string, memoId: string | null) => {
        const memo = [first, second].find((m) => m.id === memoId)
        return {
          data: memo
            ? { memo: { memo, distance: 0, sourceStream: null, rootStream: null, sourceMessages: [] } }
            : undefined,
          isLoading: false,
          isFetching: false,
          refetch: vi.fn(),
        }
      })
    })

    function detailTitle(): string | null {
      return screen.getByRole("heading", { level: 2 }).textContent
    }

    it("should keep the acted memo in the detail pane when archiving drops it from the active list", async () => {
      vi.spyOn(hooksModule, "useArchiveMemo").mockReturnValue({
        mutateAsync: vi.fn(async () => {
          results = [second]
        }),
        isPending: false,
      } as unknown as ReturnType<typeof hooksModule.useArchiveMemo>)
      const { rerender } = render(tree())
      expect(detailTitle()).toBe("Launch decision")

      await userEvent.click(screen.getByRole("button", { name: "Archive" }))
      rerender(tree())

      expect(detailTitle()).toBe("Launch decision")
    })

    it("should keep the edited memo in the detail pane when saving re-ranks it off the top", async () => {
      vi.spyOn(hooksModule, "useUpdateMemo").mockReturnValue({
        mutateAsync: vi.fn(async () => {
          results = [second, first]
        }),
        isPending: false,
      } as unknown as ReturnType<typeof hooksModule.useUpdateMemo>)
      const { rerender } = render(tree())
      expect(detailTitle()).toBe("Launch decision")

      await userEvent.click(screen.getByRole("button", { name: "Edit" }))
      await userEvent.type(screen.getByDisplayValue("Launch decision"), " v2")
      await userEvent.click(screen.getByRole("button", { name: "Save" }))
      rerender(tree())

      expect(detailTitle()).toBe("Launch decision")
    })
  })
})
