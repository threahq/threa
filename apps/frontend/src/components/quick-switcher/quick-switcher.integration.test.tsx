import type React from "react"
import { useState } from "react"
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "react-router-dom"
import { QuickSwitcher } from "./quick-switcher"
import { SidebarProvider } from "@/contexts/sidebar-context"
import { PanelProvider } from "@/contexts/panel-context"
import { SearchPanelProvider, useSearchPanel } from "@/components/search/search-panel-context"
import { StreamTypes, WORKSPACE_PERMISSION_SCOPES, type GuestDmPolicy, type WorkspaceBootstrap } from "@threahq/types"
import { createMockStream, mockStreamsList } from "@/test/fixtures"
import { getAsideState, resetAsideStoreCache } from "@/stores/aside-store"
import { createMockUser, mockUsersList } from "@/test/fixtures/users"
import { mockSearchResultsList } from "@/test/fixtures/messages"
import * as hooksModule from "@/hooks"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as createEncryptedScratchpadModule from "@/hooks/use-create-encrypted-scratchpad"
import * as createDocModule from "@/hooks/use-create-doc"
import * as e2eUnlockModule from "@/components/encryption/e2e-unlock-provider"
import * as e2eSessionStoreModule from "@/stores/e2e-session-store"
import * as authModule from "@/auth"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as streamsApiModule from "@/api/streams"
import { workspaceKeys } from "@/hooks/use-workspaces"
import * as contextsModule from "@/contexts"
import * as streamSettingsModule from "@/components/stream-settings/use-stream-settings"
import * as deviceModule from "@/lib/device"

// Note: DOM polyfills (ResizeObserver, Range, Element.getClientRects, etc.)
// are in src/test/setup.ts which runs before tests via vitest config

// react-router-dom's ESM namespace is frozen, so we can't spy on useNavigate.
// Instead we render with a bare <Router> that carries a custom `navigator` which
// records every push/replace into `mockNavigate`.
const mockNavigate = vi.fn()

const mockSearchState = {
  results: [] as typeof mockSearchResultsList,
  isLoading: false,
  search: vi.fn(),
  clear: vi.fn(),
}

// Contextual stream-command collaborators, asserted on across tests.
const mockArchiveMutateAsync = vi.fn()
const mockUnarchiveMutateAsync = vi.fn()
const mockDeleteDraft = vi.fn()
const mockOpenStreamSettings = vi.fn()

// The encrypted-scratchpad create hook is stubbed (it reaches into the sync
// engine). Kept at module scope so the onboarding tests can assert whether the
// palette created the scratchpad directly or routed through the unlock modal
// first.
const mockCreateEncryptedScratchpad = vi.fn(async () => "stream_e2e_test")
type CreateDoc = ReturnType<typeof createDocModule.useCreateDoc>
let mockCreateDoc: Omit<CreateDoc, "run"> & { run: Mock<CreateDoc["run"]> }
type CreateTopLevelDoc = ReturnType<typeof createDocModule.useCreateTopLevelDoc>
let mockCreateTopLevelDoc: Omit<CreateTopLevelDoc, "run"> & { run: Mock<CreateTopLevelDoc["run"]> }

const mockWorkspaceBootstrap = {
  data: {} as {
    streams: unknown[]
    streamMemberships: unknown[]
    users: unknown[]
    personas: unknown[]
    dmPeers?: Array<{ userId: string; streamId: string }>
  },
}

function createTestQueryClient(guestDmPolicy?: GuestDmPolicy) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  queryClient.setQueryData(workspaceKeys.bootstrap("workspace_1"), {
    viewerPermissions: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE],
    workspaceSettings: guestDmPolicy ? { guestDmPolicy } : undefined,
  } as WorkspaceBootstrap)
  return queryClient
}

function toPathString(to: { pathname: string; search?: string; hash?: string }): string {
  return `${to.pathname}${to.search ?? ""}${to.hash ?? ""}`
}

// The page the switcher opens over; a stream page lays panes out beside its stream.
let routerPathname = "/"

function RouterWrapper({ children }: { children: React.ReactNode }) {
  const [location] = useState(() => ({
    pathname: routerPathname,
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
    push: (to: unknown, _state?: unknown, opts?: { replace?: boolean }) => {
      const path =
        typeof to === "string" ? to : toPathString(to as { pathname: string; search?: string; hash?: string })
      if (opts?.replace) {
        mockNavigate(path, { replace: true })
      } else {
        mockNavigate(path)
      }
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

/**
 * Exposes the search panel provider state so tests can assert that the
 * "Search messages" command opens the dedicated search surface (and that
 * nothing else in the palette does).
 */
function SearchPanelProbe() {
  const { isOpen, query } = useSearchPanel()
  return <div data-testid="search-panel-probe" data-open={String(isOpen)} data-query={query} />
}

function ProvidersWrapper({ children }: { children: React.ReactNode }) {
  return (
    <RouterWrapper>
      <PanelProvider>
        <SidebarProvider>
          <SearchPanelProvider workspaceId="workspace_1">
            {children}
            <SearchPanelProbe />
          </SearchPanelProvider>
        </SidebarProvider>
      </PanelProvider>
    </RouterWrapper>
  )
}

function StatefulSwitcher(props: Omit<React.ComponentProps<typeof QuickSwitcher>, "open" | "onOpenChange">) {
  const [open, setOpen] = useState(true)
  return <QuickSwitcher {...props} open={open} onOpenChange={setOpen} />
}

function renderWithProviders(ui: React.ReactElement, queryClient = createTestQueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ProvidersWrapper>{ui}</ProvidersWrapper>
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

function signInAs(user: { id: string; name?: string; slug?: string }) {
  const value = user as unknown as ReturnType<typeof authModule.useUser>
  vi.spyOn(authModule, "useUser").mockReturnValue(value)
  vi.spyOn(authModule, "useOptionalUser").mockReturnValue(value)
}

function installSpies() {
  vi.spyOn(hooksModule, "useWorkspaceBootstrap").mockReturnValue({
    data: mockWorkspaceBootstrap.data,
    isLoading: false,
  } as unknown as ReturnType<typeof hooksModule.useWorkspaceBootstrap>)
  vi.spyOn(hooksModule, "useDraftScratchpads").mockReturnValue({
    createScratchpad: vi.fn(),
    deleteScratchpad: mockDeleteDraft,
  } as unknown as ReturnType<typeof hooksModule.useDraftScratchpads>)
  vi.spyOn(hooksModule, "useArchiveStream").mockReturnValue({
    mutateAsync: mockArchiveMutateAsync,
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof hooksModule.useArchiveStream>)
  vi.spyOn(hooksModule, "useUnarchiveStream").mockReturnValue({
    mutateAsync: mockUnarchiveMutateAsync,
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof hooksModule.useUnarchiveStream>)
  // `useSaveMessage` (backs the Add To-do command) resolves the saved service
  // from ServicesProvider, which this harness doesn't mount — stub the hook.
  vi.spyOn(hooksModule, "useSaveMessage").mockReturnValue({
    mutateAsync: vi.fn(async () => ({})),
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof hooksModule.useSaveMessage>)
  vi.spyOn(streamSettingsModule, "useStreamSettings").mockReturnValue({
    openStreamSettings: mockOpenStreamSettings,
  } as unknown as ReturnType<typeof streamSettingsModule.useStreamSettings>)
  vi.spyOn(hooksModule, "useCreateStream").mockReturnValue({
    mutateAsync: vi.fn(),
  } as unknown as ReturnType<typeof hooksModule.useCreateStream>)
  // `useCreateEncryptedScratchpad` reaches into `useSyncEngine`, which throws
  // outside a SyncEngineProvider. The QuickSwitcher tests don't mount one, so
  // stub the hook out instead of wiring a sync engine into the test harness.
  vi.spyOn(createEncryptedScratchpadModule, "useCreateEncryptedScratchpad").mockReturnValue(
    mockCreateEncryptedScratchpad as unknown as ReturnType<
      typeof createEncryptedScratchpadModule.useCreateEncryptedScratchpad
    >
  )
  // `useCreateDoc` also reaches into `useSyncEngine`; its gating is covered in `use-create-doc.test.ts`.
  mockCreateDoc = {
    enabled: false,
    pending: false,
    create: vi.fn(async (_title?: string) => null),
    open: vi.fn(),
    run: vi.fn(async (_title?: string) => null),
  }
  vi.spyOn(createDocModule, "useCreateDoc").mockImplementation(() => mockCreateDoc)
  mockCreateTopLevelDoc = { enabled: false, pending: false, run: vi.fn(async () => null) }
  vi.spyOn(createDocModule, "useCreateTopLevelDoc").mockImplementation(() => mockCreateTopLevelDoc)
  vi.spyOn(hooksModule, "useSearch").mockImplementation(
    () =>
      ({
        results: mockSearchState.results,
        isLoading: mockSearchState.isLoading,
        error: null,
        search: mockSearchState.search,
        clear: mockSearchState.clear,
      }) as unknown as ReturnType<typeof hooksModule.useSearch>
  )
  vi.spyOn(hooksModule, "useFormattedDate").mockReturnValue({
    formatDate: (date: Date) => date.toLocaleDateString(),
    formatTime: (date: Date) => date.toLocaleTimeString(),
    formatDateTime: (date: Date) => date.toLocaleString(),
    formatRelative: (_date: Date) => "just now",
  } as unknown as ReturnType<typeof hooksModule.useFormattedDate>)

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

  signInAs({ id: "workos_user_1", name: "Martin", slug: "martin" })

  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockImplementation(
    () => (mockWorkspaceBootstrap.data.streams ?? []) as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation(((
    _workspaceId: string | undefined,
    select: (streams: unknown[]) => unknown
  ) => select(mockWorkspaceBootstrap.data.streams ?? [])) as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(
    () => (mockWorkspaceBootstrap.data.users ?? []) as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockImplementation(
    () => (mockWorkspaceBootstrap.data.personas ?? []) as ReturnType<typeof workspaceStoreModule.useWorkspacePersonas>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockImplementation(
    () => (mockWorkspaceBootstrap.data.dmPeers ?? []) as ReturnType<typeof workspaceStoreModule.useWorkspaceDmPeers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockImplementation(
    () =>
      (mockWorkspaceBootstrap.data.streamMemberships ?? []) as ReturnType<
        typeof workspaceStoreModule.useWorkspaceStreamMemberships
      >
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue(
    null as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUnreadState>
  )

  vi.spyOn(streamsApiModule.streamsApi, "list").mockResolvedValue([])

  vi.spyOn(contextsModule, "useSettings").mockReturnValue({
    openSettings: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.useSettings>)
  vi.spyOn(contextsModule, "useStreamService").mockReturnValue({
    markAsRead: vi.fn(),
    list: vi.fn().mockResolvedValue([]),
  } as unknown as ReturnType<typeof contextsModule.useStreamService>)
  vi.spyOn(contextsModule, "useWorkspaceService").mockReturnValue({
    markAllAsRead: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.useWorkspaceService>)
}

describe("QuickSwitcher Integration Tests", () => {
  const defaultProps = {
    workspaceId: "workspace_1",
    open: true,
    onOpenChange: vi.fn(),
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    mockNavigate.mockReset()
    routerPathname = "/"
    // Reset configurable state that spies read from
    mockSearchState.results = []
    mockSearchState.isLoading = false
    mockSearchState.search = vi.fn()
    mockSearchState.clear = vi.fn()
    mockArchiveMutateAsync.mockReset()
    mockUnarchiveMutateAsync.mockReset()
    mockDeleteDraft.mockReset()
    mockOpenStreamSettings.mockReset()
    mockCreateEncryptedScratchpad.mockClear()
    mockWorkspaceBootstrap.data = {
      streams: mockStreamsList.map((stream) => ({ ...stream, createdBy: "member_1" })),
      streamMemberships: [],
      users: mockUsersList,
      personas: [],
      dmPeers: undefined,
    }
    installSpies()
  })

  describe("dialog lifecycle", () => {
    it("excludes archived streams from the default palette (they persist in the cache)", () => {
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        {
          ...(mockStreamsList[0] as object),
          id: "stream_archived_qs",
          slug: "archived-qs",
          displayName: "Archived QS Channel",
          archivedAt: "2026-03-01T00:00:00.000Z",
        },
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      expect(screen.queryByText("Archived QS Channel")).not.toBeInTheDocument()
    })

    it("lists the viewer's own asides (palette reachability) and never another member's", () => {
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_aside_mine",
          type: StreamTypes.ASIDE,
          displayName: "churn number sanity-check",
          createdBy: "member_1",
        }),
        createMockStream({
          id: "stream_aside_theirs",
          type: StreamTypes.ASIDE,
          displayName: "Member's private aside",
          createdBy: "member_2",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      expect(screen.getByText("churn number sanity-check")).toBeInTheDocument()
      expect(screen.queryByText("Member's private aside")).not.toBeInTheDocument()
    })

    it("opens a selected aside on its host page as a surface, never as a page of its own", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      resetAsideStoreCache()
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_aside_mine",
          type: StreamTypes.ASIDE,
          displayName: "churn number sanity-check",
          createdBy: "member_1",
          parentStreamId: "stream_host",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      await user.click(screen.getByText("churn number sanity-check"))

      expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_host")
      expect(getAsideState()).toMatchObject({
        hostKey: "/w/workspace_1/s",
        hostStreamId: "stream_host",
        asideId: "stream_aside_mine",
      })
    })

    it("finds a named thread by its title, and leaves threads out of the unnarrowed palette", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_thread_named",
          type: StreamTypes.THREAD,
          displayName: "Retry budget for the outbox",
          parentStreamId: "stream_channel1",
          rootStreamId: "stream_channel1",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      // Browsing: threads are the long tail, not a navigation target list.
      expect(screen.queryByText("Retry budget for the outbox")).not.toBeInTheDocument()

      await user.type(screen.getByLabelText("Quick switcher input"), "retry budget")

      expect(await screen.findByText("Retry budget for the outbox")).toBeInTheDocument()
      // The row says where the thread lives, so a bare title isn't ambiguous.
      expect(screen.getByText("Thread · in #general")).toBeInTheDocument()
    })

    it("should hide a named thread rooted in another member's aside when searching", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_aside_theirs",
          type: StreamTypes.ASIDE,
          displayName: "Member's private aside",
          createdBy: "member_2",
        }),
        createMockStream({
          id: "stream_thread_in_their_aside",
          type: StreamTypes.THREAD,
          displayName: "Retry budget in private",
          parentStreamId: "stream_aside_theirs",
          rootStreamId: "stream_aside_theirs",
        }),
        createMockStream({
          id: "stream_thread_named",
          type: StreamTypes.THREAD,
          displayName: "Retry budget for the outbox",
          parentStreamId: "stream_channel1",
          rootStreamId: "stream_channel1",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      await user.type(screen.getByLabelText("Quick switcher input"), "retry budget")

      expect(await screen.findByText("Retry budget for the outbox")).toBeInTheDocument()
      expect(screen.queryByText("Retry budget in private")).not.toBeInTheDocument()
    })

    it("ranks a thread below a top-level stream when both match only partially", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      mockWorkspaceBootstrap.data.streams = [
        createMockStream({
          id: "stream_thread_partial",
          type: StreamTypes.THREAD,
          // "budget" is a prefix here (partial band) — the stronger score of the two.
          displayName: "Budgeting the retry window",
          parentStreamId: "stream_channel1",
          rootStreamId: "stream_channel1",
        }),
        createMockStream({
          id: "stream_channel_partial",
          type: StreamTypes.CHANNEL,
          displayName: "Rebudgeted",
          slug: "rebudgeted",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      await user.type(screen.getByLabelText("Quick switcher input"), "budget")

      const rows = () => screen.getAllByRole("option").map((row) => row.textContent ?? "")
      await waitFor(() =>
        expect(rows()).toEqual(
          expect.arrayContaining([
            expect.stringContaining("#rebudgeted"),
            expect.stringContaining("Budgeting the retry window"),
          ])
        )
      )
      const position = (text: string) => rows().findIndex((row) => row.includes(text))
      expect(position("#rebudgeted")).toBeLessThan(position("Budgeting the retry window"))
    })

    it("opens a selected thread as its own page", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_thread_named",
          type: StreamTypes.THREAD,
          displayName: "Retry budget for the outbox",
          parentStreamId: "stream_channel1",
          rootStreamId: "stream_channel1",
        }),
      ]
      renderWithProviders(<QuickSwitcher {...defaultProps} open={true} />)

      await user.type(screen.getByLabelText("Quick switcher input"), "retry budget")
      await user.click(await screen.findByText("Retry budget for the outbox"))

      expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_thread_named")
    })
  })

  describe("keyboard navigation", () => {
    // Helper to check if an item is selected (component uses bg-muted class, not aria-selected)
    const isItemSelected = (element: Element | null) => {
      return element?.classList.contains("bg-muted")
    }

    describe("when popover is closed", () => {
      // Items are sorted by urgency, then activity time, then alphabetically: #general, #random, Martin, My Notes
      it("should navigate down through results with ArrowDown", async () => {
        const user = userEvent.setup()
        renderWithProviders(<QuickSwitcher {...defaultProps} />)

        // Wait for items to render (sorted alphabetically)
        await waitFor(() => {
          expect(screen.getByText("#general")).toBeInTheDocument()
        })

        // First item should be selected by default (#general is first alphabetically)
        const firstItem = screen.getByText("#general").closest("a")
        expect(isItemSelected(firstItem)).toBe(true)

        // Press ArrowDown
        await user.keyboard("{ArrowDown}")

        // Second item should now be selected (#random)
        const secondItem = screen.getByText("#random").closest("a")
        expect(isItemSelected(secondItem)).toBe(true)
        expect(isItemSelected(firstItem)).toBe(false)
      })

      it("should select current item with Enter", async () => {
        const user = userEvent.setup()
        renderWithProviders(<QuickSwitcher {...defaultProps} />)

        await waitFor(() => {
          expect(screen.getByText("#general")).toBeInTheDocument()
        })

        // First item (#general = stream_channel1) is already selected
        // Press Enter to select it
        await user.keyboard("{Enter}")

        // Should navigate to the stream
        expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_channel1")
      })
    })
  })

  describe("mode switching", () => {
    it("should switch to command mode when typing >", async () => {
      const user = userEvent.setup()
      renderWithProviders(<QuickSwitcher {...defaultProps} />)

      const input = screen.getByLabelText("Quick switcher input")
      await user.type(input, ">")

      await waitFor(() => {
        expect(screen.getByLabelText("Quick switcher input")).toBeInTheDocument()
      })
      expect(screen.getByRole("tab", { name: /command palette/i })).toHaveAttribute("aria-selected", "true")
    })
  })

  // Message search no longer lives inside the palette — the "Search messages"
  // command is the palette's entry point to the dedicated surface. The search
  // behaviors themselves (results, filters, popovers) are covered in
  // sidebar-search-panel.integration.test.tsx.
  describe("search messages command", () => {
    it("should close the palette and open the search panel", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      const onOpenChange = vi.fn()
      renderWithProviders(<QuickSwitcher {...defaultProps} initialMode="command" onOpenChange={onOpenChange} />)

      const input = screen.getByLabelText("Quick switcher input")
      await user.click(input)
      await user.type(input, "search messages")

      await waitFor(() => {
        expect(screen.getByText("Search messages")).toBeInTheDocument()
      })
      await user.click(screen.getByText("Search messages"))

      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(screen.getByTestId("search-panel-probe")).toHaveAttribute("data-open", "true")
      // The palette itself never searches — the panel owns that
      expect(mockSearchState.search).not.toHaveBeenCalled()
    })
  })

  describe("item selection", () => {
    it("keeps the top match selected when a row appears under a resting pointer, and follows the pointer once it moves", async () => {
      const user = userEvent.setup()
      renderWithProviders(<QuickSwitcher {...defaultProps} />)
      await waitFor(() => expect(document.querySelector('[data-index="1"]')).not.toBeNull())
      const row = () => document.querySelector('[data-index="1"]')!

      fireEvent.mouseEnter(row())
      expect(document.querySelector('[data-index="0"]')).toHaveAttribute("aria-selected", "true")

      fireEvent.pointerMove(row())
      expect(row()).toHaveAttribute("aria-selected", "true")
      await user.keyboard("{ArrowUp}")
      expect(document.querySelector('[data-index="0"]')).toHaveAttribute("aria-selected", "true")
    })

    it("should open in new tab with Cmd+click", async () => {
      const windowOpenSpy = vi.spyOn(window, "open").mockImplementation(() => null)
      renderWithProviders(<QuickSwitcher {...defaultProps} />)

      await waitFor(() => {
        expect(screen.getByText("#general")).toBeInTheDocument()
      })

      // Cmd+click on a stream item - Link components handle this natively
      // The test validates the Link is rendered correctly
      const item = screen.getByText("#general").closest("a")
      expect(item).toHaveAttribute("href", "/w/workspace_1/s/stream_channel1")

      windowOpenSpy.mockRestore()
    })

    // `?panel=` lists the page's columns left to right; a stream worked in becomes the route's stream, a page pane
    // opens beside the route's stream and leaves it the route.
    describe("Ctrl+Enter", () => {
      const pickGeneral = async (keys: string, onOpenChange = vi.fn()) => {
        const user = userEvent.setup()
        renderWithProviders(<QuickSwitcher {...defaultProps} onOpenChange={onOpenChange} />)
        await waitFor(() => {
          expect(screen.getByText("#general")).toBeInTheDocument()
        })
        await user.keyboard(keys)
      }

      describe("in the installed app", () => {
        beforeEach(() => {
          vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(true)
        })

        it("should open a stream to the side when the page has panes", async () => {
          routerPathname = "/w/workspace_1/s/stream_scratchpad1"
          const windowOpenSpy = vi.spyOn(window, "open").mockImplementation(() => null)
          const onOpenChange = vi.fn()
          await pickGeneral("{Control>}{Enter}{/Control}", onOpenChange)

          expect({
            navigated: mockNavigate.mock.calls,
            closed: onOpenChange.mock.calls,
            newWindow: windowOpenSpy.mock.calls,
          }).toEqual({
            navigated: [["/w/workspace_1/s/stream_channel1?panel=stream_scratchpad1-stream_channel1"]],
            closed: [[false]],
            newWindow: [],
          })
        })
      })
    })
  })

  describe("stream filtering", () => {
    it("should filter streams by name", async () => {
      const user = userEvent.setup()
      renderWithProviders(<QuickSwitcher {...defaultProps} />)

      await waitFor(() => {
        expect(screen.getByText("My Notes")).toBeInTheDocument()
      })

      // Type to filter
      const input = screen.getByLabelText("Quick switcher input")
      await user.type(input, "general")

      await waitFor(() => {
        expect(screen.getByText("#general")).toBeInTheDocument()
        expect(screen.queryByText("My Notes")).not.toBeInTheDocument()
        expect(screen.queryByText("#random")).not.toBeInTheDocument()
      })
    })

    it("should include virtual DM targets for members without DM streams", async () => {
      const user = userEvent.setup()
      mockWorkspaceBootstrap.data.dmPeers = [{ userId: "member_2", streamId: "stream_dm_existing" }]

      renderWithProviders(<QuickSwitcher {...defaultProps} />)

      const input = screen.getByLabelText("Quick switcher input")
      await user.type(input, "alice")

      await waitFor(() => {
        expect(document.querySelector('a[href="/w/workspace_1/s/draft_dm_member_3"]')).toBeInTheDocument()
      })
    })

    it("ranks an exact user match above a stream that only matches by typo", async () => {
      const user = userEvent.setup()
      mockWorkspaceBootstrap.data.dmPeers = undefined
      // "alise" is one substitution from "alice" and is not a subsequence of
      // it, so it reaches the typo band and nothing above it; the member
      // "Alice" matches her name exactly. Streams render above users and Enter
      // fires the first row, so the guess must not take that slot.
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        {
          ...(mockStreamsList[0] as object),
          id: "stream_typo_only",
          slug: "alise",
          displayName: "alise",
          archivedAt: null,
        },
      ]

      renderWithProviders(<QuickSwitcher {...defaultProps} />)

      const input = screen.getByLabelText("Quick switcher input")
      await user.type(input, "alice")

      await waitFor(() => {
        expect(document.querySelector('a[href="/w/workspace_1/s/draft_dm_member_3"]')).toBeInTheDocument()
      })
      // The typo-band stream is dropped entirely while a real match exists.
      expect(document.querySelector('a[href="/w/workspace_1/s/stream_typo_only"]')).not.toBeInTheDocument()
    })
  })

  describe("guest DM policy", () => {
    const guest = createMockUser({
      id: "member_guest",
      workosUserId: "workos_guest",
      role: "guest",
      slug: "alan",
      name: "Alan",
    })
    const draftLink = (userId: string) => `a[href="/w/workspace_1/s/draft_dm_${userId}"]`

    async function openUsersFor(policy: GuestDmPolicy | undefined) {
      signInAs({ id: "workos_user_2", name: "Kate", slug: "kate" })
      mockWorkspaceBootstrap.data.users = [...mockUsersList, guest]
      renderWithProviders(<QuickSwitcher {...defaultProps} />, createTestQueryClient(policy))
      await userEvent.setup().type(screen.getByLabelText("Quick switcher input"), "al")
      await waitFor(() => {
        expect(document.querySelector(draftLink("member_3"))).toBeInTheDocument()
      })
    }

    it("should omit a guest from the Users group of a member when guest DMs are off", async () => {
      await openUsersFor(undefined)

      expect(document.querySelector(draftLink("member_guest"))).not.toBeInTheDocument()
    })
  })

  describe("guest DM policy for a guest viewer", () => {
    const guestViewer = createMockUser({ id: "member_guest", workosUserId: "workos_guest", role: "guest" })
    const draftLink = (userId: string) => `a[href="/w/workspace_1/s/draft_dm_${userId}"]`

    it("should list only admins in the Users group of a guest when only admins may DM guests", async () => {
      signInAs({ id: "workos_guest" })
      mockWorkspaceBootstrap.data.users = [...mockUsersList, guestViewer]
      renderWithProviders(<QuickSwitcher {...defaultProps} />, createTestQueryClient("admins"))
      await userEvent.setup().type(screen.getByLabelText("Quick switcher input"), "a")
      await waitFor(() => {
        expect(document.querySelector(draftLink("member_1"))).toBeInTheDocument()
      })

      expect({
        member2: document.querySelector(draftLink("member_2")),
        member3: document.querySelector(draftLink("member_3")),
      }).toEqual({ member2: null, member3: null })
    })
  })

  describe("contextual stream commands", () => {
    it("should surface current-stream commands under a stream-named section in command mode", async () => {
      renderWithProviders(<QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_channel1" />)

      // Section header names the stream so it stays clear these are stream-specific.
      await waitFor(() => {
        expect(screen.getByText("This stream — #general")).toBeInTheDocument()
      })
      expect(screen.getByText("Archive this stream")).toBeInTheDocument()
      expect(screen.getByText("Open stream settings")).toBeInTheDocument()
      expect(screen.getByText("Browse files in this stream")).toBeInTheDocument()
      expect(screen.getByText("Labels…")).toBeInTheDocument()
      // Global commands remain available below the contextual section.
      expect(screen.getByText("New Channel")).toBeInTheDocument()
    })

    it("should offer 'Open an aside here' on a host stream and hand the stream to the layout's opener", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      const openAside = vi.fn(async () => {})
      renderWithProviders(
        <QuickSwitcher
          {...defaultProps}
          initialMode="command"
          currentStreamId="stream_channel1"
          openAside={openAside}
        />
      )

      await waitFor(() => {
        expect(screen.getByText("Open an aside here")).toBeInTheDocument()
      })
      await user.click(screen.getByText("Open an aside here"))

      expect(openAside).toHaveBeenCalledWith("stream_channel1")
      expect(defaultProps.onOpenChange).toHaveBeenCalledWith(false)
    })

    it("should create a doc in the stream in view when 'New doc' is picked, and hide it where none can be hosted", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      const { unmount } = renderWithProviders(
        <QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_channel1" />
      )
      await waitFor(() => {
        expect(screen.getByText("Open stream settings")).toBeInTheDocument()
      })
      expect(screen.queryByText("New doc")).toBeNull()
      unmount()

      mockCreateDoc.enabled = true
      renderWithProviders(<QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_channel1" />)
      await user.click(await screen.findByText("New doc"))

      expect({
        host: vi.mocked(createDocModule.useCreateDoc).mock.lastCall?.[1]?.id,
        runs: mockCreateDoc.run.mock.calls,
        closed: defaultProps.onOpenChange.mock.calls.at(-1),
      }).toEqual({ host: "stream_channel1", runs: [[]], closed: [false] })
    })

    it("should unarchive the current archived stream from the filtered command palette", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      mockWorkspaceBootstrap.data.streams = mockStreamsList.map((stream) =>
        stream.id === "stream_channel1"
          ? { ...stream, createdBy: "member_1", archivedAt: "2026-03-01T00:00:00.000Z" }
          : stream
      )
      renderWithProviders(<QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_channel1" />)

      await user.type(screen.getByLabelText("Quick switcher input"), "arch")
      expect(screen.getByText("Unarchive this stream")).toBeInTheDocument()
      expect(screen.queryByText("Archive this stream")).not.toBeInTheDocument()
      await user.click(screen.getByText("Unarchive this stream"))

      await waitFor(() =>
        expect(mockUnarchiveMutateAsync).toHaveBeenCalledWith({
          streamId: "stream_channel1",
          archivedAt: "2026-03-01T00:00:00.000Z",
        })
      )
      expect(mockArchiveMutateAsync).not.toHaveBeenCalled()
      expect(screen.queryByText("Archive #general?")).not.toBeInTheDocument()
    })

    it("should not offer unarchive to a viewer who did not create the stream", () => {
      mockWorkspaceBootstrap.data.streams = [
        ...mockStreamsList,
        createMockStream({
          id: "stream_other_owner",
          type: StreamTypes.CHANNEL,
          createdBy: "member_2",
          archivedAt: "2026-03-01T00:00:00.000Z",
        }),
      ]
      renderWithProviders(
        <QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_other_owner" />
      )

      expect(screen.queryByText("Unarchive this stream")).not.toBeInTheDocument()
      expect(screen.queryByText("Archive this stream")).not.toBeInTheDocument()
    })

    it("should hide archive actions for a thread inside a cached archived ancestor", () => {
      mockWorkspaceBootstrap.data.streams = [
        createMockStream({
          id: "stream_archived_root",
          type: StreamTypes.CHANNEL,
          createdBy: "member_1",
          archivedAt: "2026-03-01T00:00:00.000Z",
        }),
        createMockStream({
          id: "stream_child_sealed",
          type: StreamTypes.THREAD,
          createdBy: "member_1",
          parentStreamId: "stream_archived_root",
          rootStreamId: "stream_archived_root",
        }),
      ]
      renderWithProviders(
        <QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_child_sealed" />
      )

      expect(screen.queryByText("Archive this stream")).not.toBeInTheDocument()
      expect(screen.queryByText("Unarchive this stream")).not.toBeInTheDocument()
    })

    it("should confirm before archiving, and only archive after confirmation", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      renderWithProviders(<QuickSwitcher {...defaultProps} initialMode="command" currentStreamId="stream_channel1" />)

      await waitFor(() => {
        expect(screen.getByText("Archive this stream")).toBeInTheDocument()
      })
      await user.click(screen.getByText("Archive this stream"))

      // Confirmation modal appears; nothing is archived yet.
      await waitFor(() => {
        expect(screen.getByText("Archive #general?")).toBeInTheDocument()
      })
      expect(mockArchiveMutateAsync).not.toHaveBeenCalled()

      await user.click(screen.getByRole("button", { name: "Archive" }))

      await waitFor(() => {
        expect(mockArchiveMutateAsync).toHaveBeenCalledWith("stream_channel1")
      })
    })
  })

  // Asking for an encrypted scratchpad from the palette IS the onboarding
  // trigger (mirrors the sidebar): a locked / not-yet-set-up session must open
  // the shared unlock/setup modal and finish the create afterwards — not throw
  // the "called without an unlocked E2E session" error and dead-end on a toast.
  describe("encrypted scratchpad onboarding", () => {
    const mockOpenUnlock = vi.fn()
    const mockOpenSetup = vi.fn()

    const stubSession = (status: string) =>
      vi
        .spyOn(e2eSessionStoreModule, "getE2eSessionState")
        .mockReturnValue({ status } as unknown as ReturnType<typeof e2eSessionStoreModule.getE2eSessionState>)

    const stubUnlockProvider = () =>
      vi.spyOn(e2eUnlockModule, "useE2eUnlockOptional").mockReturnValue({
        openUnlock: mockOpenUnlock,
        openSetup: mockOpenSetup,
      })

    beforeEach(() => {
      mockOpenUnlock.mockReset()
      mockOpenSetup.mockReset()
    })

    it("opens the unlock modal (not an error toast) when the session is locked, then creates after unlock", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      stubSession("locked")
      stubUnlockProvider()
      renderWithProviders(<StatefulSwitcher workspaceId="workspace_1" initialMode="command" />)

      await user.click(await screen.findByText("New Encrypted Scratchpad"))
      await waitFor(() => {
        expect(screen.queryByLabelText("Quick switcher input")).not.toBeInTheDocument()
      })

      // Routed through the unlock modal; the create is deferred, not thrown.
      expect(mockOpenUnlock).toHaveBeenCalledTimes(1)
      expect(mockOpenSetup).not.toHaveBeenCalled()
      expect(mockCreateEncryptedScratchpad).not.toHaveBeenCalled()

      // Completing the unlock runs the deferred create and navigates to it.
      const onUnlocked = mockOpenUnlock.mock.calls[0][0]?.onUnlocked as () => void
      onUnlocked()

      await waitFor(() => {
        expect(mockCreateEncryptedScratchpad).toHaveBeenCalledWith(true)
        expect(mockNavigate).toHaveBeenCalledWith("/w/workspace_1/s/stream_e2e_test")
      })
    })
  })
})
