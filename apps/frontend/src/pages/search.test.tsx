import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { SidebarProvider } from "@/contexts/sidebar-context"
import { SearchPanelProvider } from "@/components/search/search-panel-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { mockSearchResultsList } from "@/test/fixtures/messages"
import { mockStreamsList } from "@/test/fixtures"
import { mockUsersList } from "@/test/fixtures/users"
import {
  createMockClusterConversation,
  createMockMemoResult,
  createMockSearchCluster,
  strayClusters,
} from "@/test/fixtures/search"
import * as hooksModule from "@/hooks"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as contextsModule from "@/contexts"
import { PanelProvider } from "@/contexts"
import { SearchPage } from "./search"
import type { MemoExplorerResult, SearchCluster, SearchResultItem, SearchRefineOutcome } from "@/api"
import * as apiModule from "@/api"
import { MAX_SEARCH_REFINE_CHARS } from "@threahq/types"

const search = vi.fn()
const clear = vi.fn()
const mockSearchState = {
  results: [] as SearchResultItem[],
  clusters: null as SearchCluster[] | null,
  memos: [] as MemoExplorerResult[],
  queryLogId: null as string | null,
  refine: null as SearchRefineOutcome | null,
  isLoading: false,
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}

function renderPage(initialEntry = "/w/workspace_1/search?q=hello") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <SidebarProvider>
            <SearchPanelProvider workspaceId="workspace_1">
              <PanelProvider>
                <Routes>
                  <Route path="/w/:workspaceId/search" element={<SearchPage />} />
                </Routes>
              </PanelProvider>
              <LocationProbe />
            </SearchPanelProvider>
          </SidebarProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

function launchCluster(hits: SearchResultItem[] = [mockSearchResultsList[0]!]): SearchCluster {
  return createMockSearchCluster({ conversation: createMockClusterConversation(), hits })
}

function resultIds(): (string | null)[] {
  return Array.from(document.querySelectorAll("[data-search-result-id]"), (row) =>
    row.getAttribute("data-search-result-id")
  )
}

describe("SearchPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    search.mockReset()
    clear.mockReset()
    mockSearchState.results = [mockSearchResultsList[1]!, mockSearchResultsList[0]!]
    mockSearchState.clusters = null
    mockSearchState.memos = []
    mockSearchState.queryLogId = null
    mockSearchState.refine = null
    mockSearchState.isLoading = false
    vi.spyOn(hooksModule, "useSearch").mockImplementation(
      () =>
        ({
          results: mockSearchState.results,
          clusters: mockSearchState.clusters ?? strayClusters(mockSearchState.results),
          memos: mockSearchState.memos,
          queryLogId: mockSearchState.queryLogId,
          refine: mockSearchState.refine,
          isLoading: mockSearchState.isLoading,
          error: null,
          search,
          clear,
        }) as unknown as ReturnType<typeof hooksModule.useSearch>
    )
    vi.spyOn(mentionablesModule, "useMentionables").mockReturnValue({
      mentionables: [],
      isLoading: false,
    } as unknown as ReturnType<typeof mentionablesModule.useMentionables>)
    vi.spyOn(mentionablesModule, "filterMentionables").mockImplementation((items) => items)
    vi.spyOn(mentionablesModule, "filterSearchMentionables").mockImplementation((items) => items)
    vi.spyOn(mentionablesModule, "filterUsersOnly").mockImplementation((items) => items)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(
      mockStreamsList as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
    )
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
      mockUsersList as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
    )
    vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([])
    vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([])
    vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([])
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: null,
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    vi.spyOn(contextsModule, "useStreamService").mockReturnValue({ get: vi.fn() } as never)
    vi.spyOn(contextsModule, "useSavedService").mockReturnValue({ create: vi.fn() } as never)
  })

  it("keeps the same rows and count when switching between grouped and ranked", async () => {
    mockSearchState.clusters = [launchCluster(), createMockSearchCluster({ hits: [mockSearchResultsList[1]!] })]
    const user = userEvent.setup()
    renderPage()

    await screen.findByText("Choosing the launch date")
    expect(document.querySelectorAll("[data-search-group]")).toHaveLength(2)
    expect(resultIds()).toEqual(["msg_1", "msg_2"])
    expect(screen.getByText("2 results")).toBeInTheDocument()

    await user.click(screen.getByRole("radio", { name: "Ranked results" }))

    expect(document.querySelectorAll("[data-search-group]")).toHaveLength(0)
    expect(screen.getByText("Choosing the launch date")).toBeInTheDocument()
    expect(resultIds()).toEqual(["msg_1", "msg_2"])
    expect(screen.getByText("2 results")).toBeInTheDocument()
  })

  it("searches as you type and leaves Enter to the result list", async () => {
    const user = userEvent.setup()
    renderPage()

    await waitFor(() => {
      expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object))
    })
    const callsBeforeEnter = search.mock.calls.length

    await user.click(screen.getByLabelText("Search messages"))
    await user.keyboard("{Enter}")

    expect(search).toHaveBeenCalledTimes(callsBeforeEnter)
    expect(screen.getByTestId("location")).toHaveTextContent("/w/workspace_1/search?q=hello")
  })

  describe("conversation rows", () => {
    it("nests the hits under a header that deep-links to the conversation start", async () => {
      mockSearchState.clusters = [launchCluster(), createMockSearchCluster({ hits: [mockSearchResultsList[1]!] })]
      renderPage()

      const header = (await screen.findByText("Choosing the launch date")).closest("a")
      expect(header).toHaveAttribute("href", "/w/workspace_1/s/stream_channel1?m=msg_first")
      expect(header).toHaveTextContent("7 messages")
      expect(header).toHaveTextContent("Martin")

      const group = document.querySelector('[data-search-group="stream_channel1"]')
      expect(group?.querySelector("[data-search-stream-label]")).toHaveTextContent("#general")
      const row = group?.querySelector('[data-search-cluster="conv_1"]')
      expect(row?.querySelector('[data-search-result-id="msg_1"]')).toBeInTheDocument()
      expect(resultIds()).toEqual(["msg_1", "msg_2"])
      expect(screen.getByText("2 results")).toBeInTheDocument()
    })
    it("heads an untitled conversation by its stream when ranked, and by its messages when grouped", async () => {
      mockSearchState.clusters = [
        createMockSearchCluster({
          conversation: createMockClusterConversation({ topicSummary: null, summary: null }),
          hits: [mockSearchResultsList[0]!],
        }),
      ]
      const user = userEvent.setup()
      renderPage()

      const row = await waitFor(() => document.querySelector('[data-search-cluster="conv_1"]')!)
      expect(row.querySelector("h3")).toBeNull()
      expect(row.querySelector('[data-search-result-id="msg_1"]')).toBeInTheDocument()

      await user.click(screen.getByRole("radio", { name: "Ranked results" }))

      const ranked = document.querySelector('[data-search-cluster="conv_1"]')!
      expect(ranked.querySelector("h3")).toHaveTextContent("#general")
      expect(ranked.querySelectorAll("[data-search-stream-label]")).toHaveLength(1)
      expect(screen.queryByText("Untitled conversation")).not.toBeInTheDocument()
    })
  })

  describe("search query log", () => {
    it("attributes the opened message, conversation, or memo to the logged search", async () => {
      mockSearchState.queryLogId = "sqlog_1"
      mockSearchState.memos = [createMockMemoResult()]
      mockSearchState.clusters = [
        createMockSearchCluster({
          conversation: createMockClusterConversation(),
          matchedVia: ["message", "memory"],
          hits: [mockSearchResultsList[0]!],
          memoIds: ["memo_1"],
        }),
      ]
      const recordSearchClick = vi.spyOn(apiModule, "recordSearchClick").mockResolvedValue(undefined)
      const user = userEvent.setup()

      const opens: [() => Promise<HTMLElement>, apiModule.SearchClickTarget][] = [
        [() => screen.findByText(/from the search results/), { kind: "message", id: "msg_1" }],
        [() => screen.findByText("Choosing the launch date"), { kind: "conversation", id: "conv_1" }],
        [() => screen.findByText("Launch decision"), { kind: "memo", id: "memo_1" }],
      ]
      for (const [target, expected] of opens) {
        const { unmount } = renderPage()
        await user.click(await target())
        expect(recordSearchClick).toHaveBeenLastCalledWith("workspace_1", "sqlog_1", expected)
        unmount()
      }
      expect(recordSearchClick).toHaveBeenCalledTimes(opens.length)
    })
  })

  describe("refine", () => {
    function refinePill() {
      return screen.getByRole("button", { name: "Refine" })
    }

    it("commits the row's prose to the URL and drops it when the chip is removed", async () => {
      const user = userEvent.setup()
      renderPage()

      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object))
      })

      await user.click(refinePill())
      const field = await screen.findByLabelText("Refinement")
      expect(field).toHaveFocus()
      expect(screen.getByRole("button", { name: "Apply refinement" })).toBeDisabled()

      await user.type(field, "only decisions")
      await user.click(screen.getByRole("button", { name: "Apply refinement" }))

      expect(screen.queryByLabelText("Refinement")).not.toBeInTheDocument()
      expect(screen.getByTestId("location")).toHaveTextContent("/w/workspace_1/search?q=hello&refine=only+decisions")
      expect(document.querySelector('[data-search-refine="only decisions"]')).toBeInTheDocument()
      await waitFor(() => {
        expect(search.mock.calls.filter((call) => call[3] !== undefined)).toEqual([
          ["hello", expect.any(Object), [], ["only decisions"]],
        ])
      })

      await user.click(screen.getByRole("button", { name: "Remove refinement only decisions" }))
      expect(screen.getByTestId("location")).toHaveTextContent("/w/workspace_1/search?q=hello")
      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object))
      })
    })

    it("restores the refine trail from the URL and shows the outcome", async () => {
      mockSearchState.refine = { applied: true, note: "Dropped the billing thread." }
      renderPage("/w/workspace_1/search?q=hello&refine=only+decisions&refine=not+billing")

      expect(Array.from(document.querySelectorAll("[data-search-refine]"), (chip) => chip.textContent)).toEqual([
        "only decisions",
        "not billing",
      ])
      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object), [], ["only decisions", "not billing"])
      })
      expect(await screen.findByText("Dropped the billing thread.")).toBeInTheDocument()
    })

    it("offers a manual retry once the refine failed, and reruns the same search", async () => {
      const user = userEvent.setup()
      mockSearchState.refine = { applied: false, note: null }
      renderPage("/w/workspace_1/search?q=hello&refine=only+decisions")

      expect(
        await screen.findByText(/Couldn't apply the refinement after two tries\. Showing all results\./)
      ).toBeInTheDocument()
      expect(document.querySelector("[data-search-refine-failed]")).toBeInTheDocument()
      expect(document.querySelector('[data-search-refine="only decisions"]')).toHaveAttribute(
        "data-search-refine-state",
        "failed"
      )
      expect(screen.getByText("#general")).toBeInTheDocument()

      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object), [], ["only decisions"])
      })
      const callsBeforeRetry = search.mock.calls.length

      await user.click(screen.getByRole("button", { name: "Retry" }))

      expect(search).toHaveBeenCalledTimes(callsBeforeRetry + 1)
      expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object), [], ["only decisions"])
    })

    it("drops an over-long refine from a shared URL and searches with the rest", async () => {
      const tooLong = "x".repeat(MAX_SEARCH_REFINE_CHARS + 1)
      renderPage(`/w/workspace_1/search?q=hello&refine=${tooLong}&refine=ok`)

      expect(Array.from(document.querySelectorAll("[data-search-refine]"), (chip) => chip.textContent)).toEqual(["ok"])
      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith("hello", expect.any(Object), [], ["ok"])
      })
    })

    it("renders a row refinement shared in the URL by its title and sends it structured", async () => {
      mockSearchState.clusters = [launchCluster()]
      renderPage("/w/workspace_1/search?q=hello&refine=drop:conv_1")

      expect(await screen.findByText("Drop Choosing the launch date")).toBeInTheDocument()
      expect(document.querySelector('[data-search-refine="drop:conv_1"]')).toBeInTheDocument()
      await waitFor(() => {
        expect(search).toHaveBeenLastCalledWith(
          "hello",
          expect.any(Object),
          [],
          [{ kind: "drop", conversationId: "conv_1" }]
        )
      })
    })
  })
})
