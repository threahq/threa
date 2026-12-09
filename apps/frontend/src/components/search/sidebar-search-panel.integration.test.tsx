/**
 * Integration tests for the sidebar search panel — the desktop search surface.
 */
import type React from "react"
import { useEffect, useState } from "react"
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "react-router-dom"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SidebarProvider } from "@/contexts/sidebar-context"
import { SearchPanelProvider, useSearchPanel } from "./search-panel-context"
import { SidebarSearchPanel } from "./sidebar-search-panel"
import { mockStreamsList } from "@/test/fixtures"
import { mockUsersList } from "@/test/fixtures/users"
import { mockSearchResultsList } from "@/test/fixtures/messages"
import type { AuthorType } from "@threahq/types"
import {
  createMockClusterConversation,
  createMockMemoResult,
  createMockSearchCluster,
  strayClusters,
} from "@/test/fixtures/search"
import type { MemoExplorerResult, SearchCluster, SearchRefineOutcome } from "@/api"
import * as apiModule from "@/api"
import * as hooksModule from "@/hooks"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as contextsModule from "@/contexts"

const mockNavigate = vi.fn()
let workspaceStreams = mockStreamsList

type MockSearchResult = Omit<(typeof mockSearchResultsList)[number], "authorType"> & { authorType: AuthorType }

const mockSearchState = {
  results: [] as MockSearchResult[],
  /** Defaults to one single-message row per result. */
  clusters: null as SearchCluster[] | null,
  memos: [] as MemoExplorerResult[],
  queryLogId: null as string | null,
  refine: null as SearchRefineOutcome | null,
  isLoading: false,
  search: vi.fn(),
  clear: vi.fn(),
}

function launchCluster(hits: MockSearchResult[] = [mockSearchResultsList[0]!]): SearchCluster {
  return createMockSearchCluster({ conversation: createMockClusterConversation(), hits })
}

function resultIds(): (string | null)[] {
  return Array.from(document.querySelectorAll("[data-search-result-id]"), (row) =>
    row.getAttribute("data-search-result-id")
  )
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

function toPathString(to: { pathname: string; search?: string; hash?: string }): string {
  return `${to.pathname}${to.search ?? ""}${to.hash ?? ""}`
}

function RouterWrapper({ children }: { children: React.ReactNode }) {
  const [location] = useState(() => ({
    pathname: "/",
    search: "",
    hash: "",
    state: null,
    key: "default",
  }))
  const navigator = {
    createHref: (to: unknown) => {
      if (typeof to === "string") return to
      return toPathString(to as { pathname: string; search?: string; hash?: string })
    },
    encodeLocation: (to: unknown) => {
      if (typeof to === "string") return { pathname: to, search: "", hash: "" }
      return to as { pathname: string; search: string; hash: string }
    },
    push: (to: unknown) => {
      const path =
        typeof to === "string" ? to : toPathString(to as { pathname: string; search?: string; hash?: string })
      mockNavigate(path)
    },
    replace: (to: unknown) => {
      const path =
        typeof to === "string" ? to : toPathString(to as { pathname: string; search?: string; hash?: string })
      mockNavigate(path, { replace: true })
    },
    go: () => {},
    listen: () => () => {},
    block: () => () => {},
  }
  return (
    <Router
      location={location}
      navigator={navigator as unknown as Parameters<typeof Router>[0]["navigator"]}
      navigationType={"POP" as Parameters<typeof Router>[0]["navigationType"]}
    >
      {children}
    </Router>
  )
}

/** Exposes provider state so tests can assert open/close transitions. */
function SearchPanelProbe() {
  const { isOpen, query, openSearch } = useSearchPanel()
  return (
    <>
      <div data-testid="search-panel-probe" data-open={String(isOpen)} data-query={query} />
      {/* Stands in for the global mod+shift+f handler, which calls openSearch() */}
      <button onClick={() => openSearch()}>Trigger open search</button>
    </>
  )
}

/** Opens the panel on mount so `closeSearch` transitions are observable. */
function OpenOnMount({ children }: { children: React.ReactNode }) {
  const { openSearch } = useSearchPanel()
  const [opened, setOpened] = useState(false)
  if (!opened) {
    setOpened(true)
    openSearch()
  }
  return <>{children}</>
}

function renderPanel() {
  const queryClient = createTestQueryClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterWrapper>
          <SidebarProvider>
            <SearchPanelProvider workspaceId="workspace_1">
              <OpenOnMount>
                <SidebarSearchPanel workspaceId="workspace_1" />
                <SearchPanelProbe />
              </OpenOnMount>
            </SearchPanelProvider>
          </SidebarProvider>
        </RouterWrapper>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

const mentionablesFilterFn = (items: unknown[], query: string) => {
  if (!query) return items
  const q = query.toLowerCase()
  return (items as { name: string; slug: string }[]).filter(
    (i) => i.slug.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
  )
}

function installSpies() {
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
        search: mockSearchState.search,
        clear: mockSearchState.clear,
      }) as unknown as ReturnType<typeof hooksModule.useSearch>
  )

  vi.spyOn(mentionablesModule, "useMentionables").mockReturnValue({
    mentionables: [
      { id: "user_1", slug: "martin", name: "Martin", type: "user" },
      { id: "user_2", slug: "kate", name: "Kate", type: "user" },
    ],
    isLoading: false,
  } as unknown as ReturnType<typeof mentionablesModule.useMentionables>)
  vi.spyOn(mentionablesModule, "filterMentionables").mockImplementation(
    mentionablesFilterFn as unknown as typeof mentionablesModule.filterMentionables
  )
  vi.spyOn(mentionablesModule, "filterSearchMentionables").mockImplementation(((items: unknown[], query: string) => {
    const filtered = (items as { type?: string }[]).filter((i) => i.type !== "broadcast")
    return mentionablesFilterFn(filtered, query)
  }) as unknown as typeof mentionablesModule.filterSearchMentionables)
  vi.spyOn(mentionablesModule, "filterUsersOnly").mockImplementation(((items: unknown[], query: string) => {
    const usersOnly = (items as { type?: string }[]).filter((i) => i.type === "user")
    return mentionablesFilterFn(usersOnly, query)
  }) as unknown as typeof mentionablesModule.filterUsersOnly)

  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockImplementation(
    () => workspaceStreams as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(
    () => mockUsersList as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockImplementation(
    () => [] as ReturnType<typeof workspaceStoreModule.useWorkspacePersonas>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockImplementation(
    () => [] as ReturnType<typeof workspaceStoreModule.useWorkspaceBots>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockImplementation(
    () => [] as ReturnType<typeof workspaceStoreModule.useWorkspaceDmPeers>
  )

  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: null,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(contextsModule, "useStreamService").mockReturnValue({
    get: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.useStreamService>)
  vi.spyOn(contextsModule, "useSavedService").mockReturnValue({
    create: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.useSavedService>)
}

describe("SidebarSearchPanel Integration Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockNavigate.mockReset()
    localStorage.clear()
    workspaceStreams = mockStreamsList
    mockSearchState.results = []
    mockSearchState.clusters = null
    mockSearchState.memos = []
    mockSearchState.queryLogId = null
    mockSearchState.refine = null
    mockSearchState.isLoading = false
    mockSearchState.search = vi.fn()
    mockSearchState.clear = vi.fn()
    installSpies()
  })

  describe("results", () => {
    it("renders one row per hit with its stream and highlighted match terms", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await waitFor(() => {
        expect(screen.getByText("#general")).toBeInTheDocument()
        expect(screen.getByText("#random")).toBeInTheDocument()
      })

      // The matched term renders inside a <mark>
      const marks = document.querySelectorAll("mark")
      const markTexts = Array.from(marks, (m) => m.textContent?.toLowerCase())
      expect(markTexts).toContain("hello")
    })

    it("defaults to grouped rows and persists ranked mode per workspace in API order", async () => {
      mockSearchState.results = [mockSearchResultsList[1]!, mockSearchResultsList[0]!]
      const user = userEvent.setup()
      const view = renderPanel()
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      expect(await screen.findByText("#general")).toBeInTheDocument()
      expect(screen.getByRole("radio", { name: "Grouped results" })).toHaveAttribute("data-state", "on")
      await user.click(screen.getByRole("radio", { name: "Ranked results" }))

      expect(resultIds()).toEqual(["msg_2", "msg_1"])
      expect(document.querySelectorAll("[data-search-stream-label]")).toHaveLength(2)
      expect(localStorage.getItem("threa-search-result-display:workspace_1")).toBe("ranked")

      view.unmount()
      renderPanel()
      const persistedEditor = screen.getByLabelText("Search messages")
      await user.click(persistedEditor)
      await user.type(persistedEditor, "hello")
      expect(await screen.findByText("#general")).toBeInTheDocument()
      expect(screen.getByRole("radio", { name: "Ranked results" })).toHaveAttribute("data-state", "on")
    })

    it("does not send more than five quoted phrases", async () => {
      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, '"one" "two" "three" "four" "five" "six"')

      expect(screen.getByText("Search supports at most 5 quoted phrases.")).toBeInTheDocument()
      expect(mockSearchState.search).not.toHaveBeenCalled()
    })

    it("marks a thread result archived when its root stream is archived", async () => {
      const root = { ...mockStreamsList[0]!, archivedAt: "2026-01-01T00:00:00Z" }
      const thread = { ...mockStreamsList[1]!, id: "stream_thread1", parentStreamId: root.id, rootStreamId: root.id }
      workspaceStreams = [root, thread]
      mockSearchState.results = [{ ...mockSearchResultsList[0]!, streamId: thread.id }]

      const user = userEvent.setup()
      renderPanel()
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      expect(await screen.findByLabelText("Archived stream")).toBeInTheDocument()
    })

    it("loads one missing stream request for multiple results from that stream", async () => {
      const missing = { ...mockStreamsList[0]!, id: "stream_missing" }
      const get = vi.fn().mockResolvedValue(missing)
      vi.spyOn(contextsModule, "useStreamService").mockReturnValue({
        get,
      } as unknown as ReturnType<typeof contextsModule.useStreamService>)
      mockSearchState.results = [
        { ...mockSearchResultsList[0]!, streamId: missing.id },
        { ...mockSearchResultsList[1]!, id: "msg_missing_2", streamId: missing.id },
      ]

      const user = userEvent.setup()
      renderPanel()
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
      expect(get).toHaveBeenCalledWith("workspace_1", missing.id)
    })

    it("shows three hits per conversation and expands the rest on demand", async () => {
      const hits = Array.from({ length: 5 }, (_, i) => ({
        ...mockSearchResultsList[0]!,
        id: `msg_${i + 1}`,
        content: `Hit number ${i + 1}`,
      }))
      mockSearchState.results = hits
      mockSearchState.clusters = [launchCluster(hits)]

      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await screen.findByText("Choosing the launch date")
      expect(resultIds()).toEqual(["msg_1", "msg_2", "msg_3"])
      expect(screen.getByText("5 results in 1 stream")).toBeInTheDocument()

      await user.click(screen.getByRole("button", { name: "2 more in this conversation" }))
      expect(resultIds()).toEqual(["msg_1", "msg_2", "msg_3", "msg_4", "msg_5"])
    })

    it("attributes the opened result to the logged search, by click and by keyboard", async () => {
      mockSearchState.results = mockSearchResultsList
      mockSearchState.memos = [createMockMemoResult()]
      mockSearchState.clusters = [
        createMockSearchCluster({
          conversation: createMockClusterConversation(),
          matchedVia: ["message", "memory"],
          hits: [mockSearchResultsList[0]!],
          memoIds: ["memo_1"],
        }),
        createMockSearchCluster({ hits: [mockSearchResultsList[1]!] }),
      ]
      mockSearchState.queryLogId = "sqlog_1"
      const recordSearchClick = vi.spyOn(apiModule, "recordSearchClick").mockResolvedValue(undefined)

      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await user.click(await screen.findByText(/from the search results/))
      expect(recordSearchClick).toHaveBeenLastCalledWith("workspace_1", "sqlog_1", { kind: "message", id: "msg_1" })

      await user.click(screen.getByText("Choosing the launch date"))
      expect(recordSearchClick).toHaveBeenLastCalledWith("workspace_1", "sqlog_1", {
        kind: "conversation",
        id: "conv_1",
      })

      await user.click(screen.getByText("Launch decision"))
      expect(recordSearchClick).toHaveBeenLastCalledWith("workspace_1", "sqlog_1", { kind: "memo", id: "memo_1" })

      await user.click(editor)
      await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
      expect(recordSearchClick).toHaveBeenLastCalledWith("workspace_1", "sqlog_1", { kind: "message", id: "msg_2" })
    })

    it("calls the search API (debounced) as the query changes", async () => {
      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenCalled()
      })
      expect(mockSearchState.search).toHaveBeenCalledWith("hello", { status: ["active", "archived"] })
    })

    it("should still search when the users list changes identity during the debounce", async () => {
      function useUsersRewrittenEvery100ms() {
        const [users, setUsers] = useState(mockUsersList)
        useEffect(() => {
          const timer = setInterval(() => setUsers([...mockUsersList]), 100)
          return () => clearInterval(timer)
        }, [])
        return users as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
      }
      vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(useUsersRewrittenEvery100ms)
      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      await waitFor(() => expect(mockSearchState.search).toHaveBeenCalled())
      expect(mockSearchState.search.mock.calls).toEqual([["hello", { status: ["active", "archived"] }]])
    })
  })

  describe("conversation rows", () => {
    it("nests hits under a header that deep-links to the conversation start", async () => {
      mockSearchState.results = mockSearchResultsList
      mockSearchState.clusters = [launchCluster(), createMockSearchCluster({ hits: [mockSearchResultsList[1]!] })]

      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      const header = (await screen.findByText("Choosing the launch date")).closest("a")
      expect(header).toHaveAttribute("href", "/w/workspace_1/s/stream_channel1?m=msg_first")
      expect(header).toHaveTextContent("7 messages")
      expect(header).toHaveTextContent("Martin")
      const row = document.querySelector('[data-search-cluster="conv_1"]')
      expect(row?.querySelector('[data-search-result-id="msg_1"]')).toBeInTheDocument()
      expect(screen.getByText("2 results in 2 streams")).toBeInTheDocument()

      // Enter opens the active MESSAGE hit, never the conversation header
      await user.keyboard("{Enter}")
      expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_channel1?m=msg_1")
    })

    it("gathers a memo hit as a chip after the group's rows and links the memory explorer on the same words", async () => {
      mockSearchState.results = mockSearchResultsList
      mockSearchState.memos = [createMockMemoResult()]
      mockSearchState.clusters = [
        createMockSearchCluster({
          conversation: createMockClusterConversation(),
          matchedVia: ["memory"],
          hits: [mockSearchResultsList[0]!],
          memoIds: ["memo_1"],
        }),
      ]

      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")

      const chip = (await screen.findByText("Launch decision")).closest("a")
      expect(chip).toHaveAttribute("href", "/w/workspace_1/memory?q=hello&memo=memo_1")
      const group = document.querySelector('[data-search-group="stream_channel1"]')
      expect(group).toContainElement(chip)
      const row = group!.querySelector('[data-search-cluster="conv_1"]')
      expect(row).not.toContainElement(chip)
      expect(row!.compareDocumentPosition(chip!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(screen.getByRole("link", { name: "Search memory" })).toHaveAttribute(
        "href",
        "/w/workspace_1/memory?q=hello"
      )

      // Enter opens the active MESSAGE hit, never a memo
      await user.keyboard("{Enter}")
      expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_channel1?m=msg_1")
      expect(mockNavigate).not.toHaveBeenCalledWith(expect.stringContaining("/memory"))
    })
  })

  describe("grouped view", () => {
    const secondGeneralHit = {
      ...mockSearchResultsList[0]!,
      id: "msg_1b",
      content: "Second hit in general",
    }

    function twoStreamState() {
      mockSearchState.results = [mockSearchResultsList[0]!, secondGeneralHit, mockSearchResultsList[1]!]
      mockSearchState.clusters = [
        createMockSearchCluster({ hits: [mockSearchResultsList[0]!, secondGeneralHit] }),
        createMockSearchCluster({ hits: [mockSearchResultsList[1]!] }),
      ]
    }

    async function typeQuery(user: ReturnType<typeof userEvent.setup>) {
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")
      return editor
    }

    function groupSections(): HTMLElement[] {
      return Array.from(document.querySelectorAll<HTMLElement>("[data-search-group]"))
    }

    it("heads each stream with its breadcrumb and result count, and collapses it away", async () => {
      twoStreamState()
      const user = userEvent.setup()
      renderPanel()
      await typeQuery(user)

      await screen.findByText(/from the search results/)
      expect(groupSections().map((section) => section.getAttribute("data-search-group"))).toEqual([
        "stream_channel1",
        "stream_channel2",
      ])
      const [general, random] = groupSections()
      expect(within(general!).getByText("#general")).toBeInTheDocument()
      expect(within(random!).getByText("#random")).toBeInTheDocument()
      const header = within(general!).getByRole("button", { expanded: true })
      expect(header).toHaveTextContent("2")
      expect(resultIds()).toEqual(["msg_1", "msg_1b", "msg_2"])

      await user.click(header)

      expect(header).toHaveAttribute("aria-expanded", "false")
      expect(resultIds()).toEqual(["msg_2"])
      expect(screen.getByText("3 results in 2 streams")).toBeInTheDocument()
    })
  })
  describe("filter syntax", () => {
    it("widens date-only before:/after: filters to local-midnight ISO datetimes in the API call", async () => {
      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "before:2026-06-19 hello")

      // The API validates z.string().datetime(); the bare YYYY-MM-DD from the
      // query syntax must arrive as the start of that date in local time
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenCalledWith("hello", {
          before: new Date(2026, 5, 19).toISOString(),
          status: ["active", "archived"],
        })
      })
    })

    it("resolves from:@slug filters to user ids in the API call", async () => {
      const user = userEvent.setup()
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "from:@martin hello")

      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenCalledWith("hello", {
          from: "member_1",
          status: ["active", "archived"],
        })
      })
    })
  })

  describe("add-filter menu", () => {
    async function openFilterMenu(user: ReturnType<typeof userEvent.setup>) {
      await waitFor(() => {
        expect(screen.getByLabelText("Search messages")).toHaveFocus()
      })
      await user.click(screen.getByRole("button", { name: /add search filter/i }))
      await waitFor(() => {
        expect(screen.getByText("From user")).toBeInTheDocument()
      })
    }

    it("adds a from: filter without typing any syntax", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      renderPanel()
      await openFilterMenu(user)

      await user.click(screen.getByText("From user"))
      await waitFor(() => {
        expect(screen.getByPlaceholderText("Search users...")).toBeInTheDocument()
      })
      await user.click(screen.getByText("Martin"))

      // The query string is rewritten with the filter syntax and renders as a
      // chip. The trailing space must survive the editor round-trip — without
      // it the cursor sits inside the filter token and re-opens the typed
      // suggestion popover when the input regains focus.
      const editor = screen.getByLabelText("Search messages")
      await waitFor(() => {
        expect(editor.textContent).toContain("from:@martin ")
        expect(screen.getByRole("button", { name: /remove filter @martin/i })).toBeInTheDocument()
      })
      // The slug resolves to the user id in the API call, same as the typed path
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenCalledWith("", { from: "member_1", status: ["active", "archived"] })
      })
    })

    it("keeps menu keystrokes away from result navigation", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup({ pointerEventsCheck: 0 })
      renderPanel()

      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")
      await waitFor(() => {
        expect(screen.getByText(/from the search results/)).toBeInTheDocument()
      })

      await openFilterMenu(user)
      await user.keyboard("{ArrowDown}{Enter}")

      // The keystrokes drove the menu (now in a value picker), not the results
      expect(mockNavigate).not.toHaveBeenCalled()
      expect(document.querySelector('[aria-current="true"]')).toBeNull()
    })
  })

  // The mention suggestion popover behaviors ride with SEARCH_FILTER_TRIGGERS.
  describe("suggestion popover", () => {
    async function openMentionPopover(user: ReturnType<typeof userEvent.setup>) {
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "test @")
      // Scope to the suggestion listbox — "Martin" can also appear as a result
      // row's author name in the panel behind the popover
      await waitFor(() => {
        expect(screen.getByRole("option", { name: /martin/i })).toBeInTheDocument()
      })
      return editor
    }

    it("selects the popover item with Enter instead of opening a result", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup()
      renderPanel()
      const editor = await openMentionPopover(user)

      await user.keyboard("{Enter}")

      await waitFor(() => {
        expect(editor.textContent).toContain("@martin")
      })
      expect(mockNavigate).not.toHaveBeenCalled()
    })
  })

  describe("refine", () => {
    const baseFilters = { status: ["active", "archived"] }

    async function typeQuery(user: ReturnType<typeof userEvent.setup>, query = "hello") {
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, query)
      return editor
    }

    function refinePill() {
      return screen.getByRole("button", { name: "Refine" })
    }

    async function commitRefine(user: ReturnType<typeof userEvent.setup>, text: string) {
      await user.click(refinePill())
      await user.type(await screen.findByLabelText("Refinement"), text)
      await user.keyboard("{Enter}")
    }

    it("commits the prose as a chip from the commit segment, closes the row, and searches with it", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup()
      renderPanel()
      await typeQuery(user)
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenLastCalledWith("hello", baseFilters)
      })

      await user.click(refinePill())
      await user.type(await screen.findByLabelText("Refinement"), "only decisions")
      await user.click(screen.getByRole("button", { name: "Apply refinement" }))

      expect(screen.queryByLabelText("Refinement")).not.toBeInTheDocument()
      expect(document.querySelector('[data-search-refine="only decisions"]')).toBeInTheDocument()
      // The query field never carried the prose
      expect(screen.getByTestId("search-panel-probe")).toHaveAttribute("data-query", "hello")
      await waitFor(() => {
        expect(mockSearchState.search.mock.calls.filter((call) => call[3] !== undefined)).toEqual([
          ["hello", baseFilters, [], ["only decisions"]],
        ])
      })

      await user.click(screen.getByRole("button", { name: "Remove refinement only decisions" }))
      expect(document.querySelector("[data-search-refine]")).not.toBeInTheDocument()
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenLastCalledWith("hello", baseFilters)
      })
    })

    it("reopens the row prefilled from a chip's text and replaces that chip in place", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup()
      renderPanel()
      await typeQuery(user)
      await commitRefine(user, "only decisions")
      await commitRefine(user, "newest first")

      await user.click(screen.getByRole("button", { name: "only decisions" }))
      const field = await screen.findByLabelText("Refinement")
      expect(field).toHaveValue("only decisions")

      await user.clear(field)
      await user.type(field, "only launch decisions")
      await user.keyboard("{Enter}")

      expect(
        Array.from(document.querySelectorAll("[data-search-refine]"), (chip) => chip.getAttribute("data-search-refine"))
      ).toEqual(["only launch decisions", "newest first"])
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenLastCalledWith(
          "hello",
          baseFilters,
          [],
          ["only launch decisions", "newest first"]
        )
      })
    })

    it("offers a manual retry once the refine failed, and reruns the same search", async () => {
      mockSearchState.results = mockSearchResultsList
      mockSearchState.refine = { applied: false, note: null }

      const user = userEvent.setup()
      renderPanel()
      await typeQuery(user)
      await commitRefine(user, "only decisions")

      expect(
        await screen.findByText(/Couldn't apply the refinement after two tries\. Showing all results\./)
      ).toBeInTheDocument()
      expect(document.querySelector("[data-search-refine-failed]")).toBeInTheDocument()
      expect(document.querySelector('[data-search-refine="only decisions"]')).toHaveAttribute(
        "data-search-refine-state",
        "failed"
      )
      // The unrefined list is still the list on screen
      expect(screen.getByText("#general")).toBeInTheDocument()

      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenLastCalledWith("hello", baseFilters, [], ["only decisions"])
      })
      const callsBeforeRetry = mockSearchState.search.mock.calls.length

      await user.click(screen.getByRole("button", { name: "Retry" }))

      expect(mockSearchState.search).toHaveBeenCalledTimes(callsBeforeRetry + 1)
      expect(mockSearchState.search).toHaveBeenLastCalledWith("hello", baseFilters, [], ["only decisions"])
    })

    it("opens the first result on Enter in the query field", async () => {
      mockSearchState.results = mockSearchResultsList

      const user = userEvent.setup()
      renderPanel()
      await typeQuery(user, "/etc")
      await waitFor(() => {
        expect(mockSearchState.search).toHaveBeenLastCalledWith("/etc", baseFilters)
      })

      await user.keyboard("{Enter}")

      expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_channel1?m=msg_1")
    })
  })

  describe("row menu", () => {
    const baseFilters = { status: ["active", "archived"] }

    async function renderWithConversationRow() {
      mockSearchState.results = mockSearchResultsList
      mockSearchState.clusters = [launchCluster()]
      const user = userEvent.setup()
      renderPanel()
      const editor = screen.getByLabelText("Search messages")
      await user.click(editor)
      await user.type(editor, "hello")
      await screen.findByText("Choosing the launch date")
      return user
    }

    /** The header row's own action cluster, not the nested hit's. */
    function conversationHeader(): HTMLElement {
      return document.querySelector('[data-search-conversation-id="conv_1"]')!.parentElement as HTMLElement
    }

    async function openConversationMenu(user: ReturnType<typeof userEvent.setup>) {
      await user.click(within(conversationHeader()).getByRole("button", { name: "Row actions" }))
      return screen.findByRole("menu")
    }

    it("refines by the row on More like this, and renders the chip by the row's title", async () => {
      const user = await renderWithConversationRow()

      await openConversationMenu(user)
      await user.click(screen.getByRole("menuitem", { name: "More like this" }))

      expect(document.querySelector('[data-search-refine="more:conv_1"]')).toBeInTheDocument()
      expect(screen.getByText("More like Choosing the launch date")).toBeInTheDocument()
      await waitFor(() => {
        expect(mockSearchState.search.mock.calls.filter((call) => call[3] !== undefined)).toEqual([
          ["hello", baseFilters, [], [{ kind: "more", conversationId: "conv_1" }]],
        ])
      })
    })

    it("waits for the button to come up when contextmenu fires on mousedown, so the release selects nothing", async () => {
      const user = await renderWithConversationRow()

      fireEvent.contextMenu(conversationHeader(), { buttons: 2 })
      expect(screen.queryByRole("menu")).not.toBeInTheDocument()

      fireEvent.mouseUp(window)
      expect(await screen.findByRole("menu")).toBeInTheDocument()
      expect(screen.getByRole("menuitem", { name: "Drop" })).toBeInTheDocument()
      expect(mockSearchState.search.mock.calls.filter((call) => call[3] !== undefined)).toEqual([])

      await user.click(screen.getByRole("menuitem", { name: "Drop" }))
      expect(document.querySelector('[data-search-refine="drop:conv_1"]')).toBeInTheDocument()
    })

    it("opens the row and its stream, and saves the row's first hit", async () => {
      const user = await renderWithConversationRow()

      await openConversationMenu(user)
      expect(screen.getByRole("menuitem", { name: "Open conversation" })).toHaveAttribute(
        "href",
        "/w/workspace_1/s/stream_channel1?m=msg_first"
      )
      expect(screen.getByRole("menuitem", { name: "Show in #general" })).toHaveAttribute(
        "href",
        "/w/workspace_1/s/stream_channel1"
      )
      expect(screen.getByRole("menuitem", { name: "Save for later" })).toBeInTheDocument()
    })
  })
})
