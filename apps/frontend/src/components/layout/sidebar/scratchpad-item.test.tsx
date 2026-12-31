import { describe, expect, it, beforeEach, vi } from "vitest"
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom"
import { fireEvent, render, screen, waitFor, within } from "@/test"
import { StreamTypes, Visibilities } from "@threahq/types"
import { ScratchpadItem } from "./scratchpad-item"
import { SidebarRowOpenersProvider } from "./sidebar-row-openers"
import type { StreamItemData } from "./types"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as streamSettingsModule from "@/components/stream-settings/use-stream-settings"
import * as itemDrawerModule from "./use-sidebar-item-drawer"
import * as sidebarActionsModule from "./sidebar-actions"

const collapseOnMobile = vi.fn()
const archiveStream = vi.fn(async () => {})
const deleteScratchpad = vi.fn(async () => {})
const openStreamSettings = vi.fn()

function LocationEcho() {
  const location = useLocation()
  return (
    <>
      <div data-testid="location">{location.pathname}</div>
      <div data-testid="location-search">{location.search}</div>
    </>
  )
}

function renderWithRouter(ui: React.ReactElement, initialPath = "/w/workspace_1/stream/stream_scratchpad_1") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <SidebarRowOpenersProvider>{ui}</SidebarRowOpenersProvider>
              <LocationEcho />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  )
}

function createScratchpad(overrides: Partial<StreamItemData> = {}): StreamItemData {
  return {
    id: "stream_scratchpad_1",
    workspaceId: "workspace_1",
    type: StreamTypes.SCRATCHPAD,
    displayName: "Notes",
    slug: null,
    description: null,
    visibility: Visibilities.PRIVATE,
    parentStreamId: null,
    rootStreamId: null,
    treeRootId: null,
    companionMode: "on",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: "2026-03-03T09:00:00Z",
    updatedAt: "2026-03-03T09:00:00Z",
    archivedAt: null,
    urgency: "activity",
    section: "recent",
    lastMessagePreview: null,
    ...overrides,
  }
}

describe("ScratchpadItem", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    collapseOnMobile.mockReset()
    archiveStream.mockReset()
    deleteScratchpad.mockReset()
    openStreamSettings.mockReset()

    vi.spyOn(contextsModule, "useSidebarControls").mockReturnValue({
      collapseOnMobile,
      registerOpenMenu: vi.fn(() => () => {}),
    })

    vi.spyOn(hooksModule, "isDraftId").mockImplementation((id: string) => id.startsWith("draft_"))
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: () => "Ariadne",
      getActorAvatar: () => null,
    } as unknown as ReturnType<typeof hooksModule.useActors>)
    vi.spyOn(hooksModule, "useArchiveStream").mockReturnValue({
      mutateAsync: archiveStream,
    } as unknown as ReturnType<typeof hooksModule.useArchiveStream>)
    vi.spyOn(hooksModule, "useDraftScratchpads").mockReturnValue({
      deleteScratchpad,
    } as unknown as ReturnType<typeof hooksModule.useDraftScratchpads>)
    vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation(() => {
      throw new Error("ScratchpadItem should not call useStreamOrDraft")
    })

    vi.spyOn(streamSettingsModule, "useStreamSettings").mockReturnValue({
      openStreamSettings,
    } as unknown as ReturnType<typeof streamSettingsModule.useStreamSettings>)

    vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("mouse")

    vi.spyOn(itemDrawerModule, "useSidebarItemDrawer").mockImplementation(
      ({ collapseOnMobile }: { collapseOnMobile: () => void }) =>
        ({
          drawerOpen: false,
          setDrawerOpen: vi.fn(),
          handleClick: () => collapseOnMobile(),
          touchCapable: false,
          longPress: {
            handlers: {
              onTouchStart: undefined,
              onTouchEnd: undefined,
              onTouchMove: undefined,
              onContextMenu: undefined,
            },
            isPressed: false,
          },
          touchHandlers: {},
          swipe: { handlers: {}, offset: 0, offsetY: 0, isLocked: false, arm: "primary" },
        }) as unknown as ReturnType<typeof itemDrawerModule.useSidebarItemDrawer>
    )

    vi.spyOn(sidebarActionsModule, "SidebarActionMenu").mockImplementation((({
      actions,
      ariaLabel,
    }: {
      actions: Array<{ id: string; label: string; onSelect: () => void }>
      ariaLabel: string
    }) => (
      <div aria-label={ariaLabel}>
        {actions.map((action) => (
          <button key={action.id} type="button" onClick={action.onSelect}>
            {action.label}
          </button>
        ))}
      </div>
    )) as unknown as typeof sidebarActionsModule.SidebarActionMenu)
    vi.spyOn(sidebarActionsModule, "SidebarActionDrawer").mockImplementation(() => null)
  })

  it("archives real scratchpads without mounting the page-level stream hook", async () => {
    renderWithRouter(
      <ScratchpadItem
        workspaceId="workspace_1"
        stream={createScratchpad()}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
      />
    )

    expect(screen.getByText("Settings")).toBeInTheDocument()

    const initialPath = screen.getByTestId("location").textContent

    fireEvent.click(screen.getByText("Archive"))

    await waitFor(() => {
      expect(archiveStream).toHaveBeenCalledWith("stream_scratchpad_1")
    })
    expect(screen.getByTestId("location").textContent).toBe(initialPath)
  })

  it("deletes draft scratchpads directly and navigates away when the active draft is removed", async () => {
    renderWithRouter(
      <ScratchpadItem
        workspaceId="workspace_1"
        stream={createScratchpad({ id: "draft_scratchpad_1", displayName: null })}
        isActive
        unreadCount={0}
        mentionCount={0}
      />,
      "/w/workspace_1/drafts/draft_scratchpad_1"
    )

    expect(screen.queryByText("Settings")).not.toBeInTheDocument()
    expect(screen.getByText("New scratchpad")).toBeInTheDocument()

    fireEvent.click(screen.getByText("Delete"))

    await waitFor(() => {
      expect(deleteScratchpad).toHaveBeenCalledWith("draft_scratchpad_1")
      expect(screen.getByTestId("location").textContent).toBe("/w/workspace_1")
    })
    expect(archiveStream).not.toHaveBeenCalled()
  })

  it("adds a Settle action ahead of Settings when the row is in the Inbox", () => {
    renderWithRouter(
      <ScratchpadItem
        workspaceId="workspace_1"
        stream={createScratchpad()}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={vi.fn()}
      />
    )

    const menu = screen.getByLabelText("Stream actions")
    const labels = within(menu)
      .getAllByRole("button")
      .map((button) => button.textContent)
    expect(labels[0]).toBe("Settle")
    expect(labels).toContain("Settings")
  })

  it("dims a held Inbox scratchpad row and shows the row Settle button", () => {
    renderWithRouter(
      <ScratchpadItem
        workspaceId="workspace_1"
        stream={createScratchpad()}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={vi.fn()}
      />
    )

    const avatarRow = screen.getByText("Notes").parentElement!.parentElement!.parentElement!
    expect(avatarRow).toHaveClass("opacity-60")
    const rowButtons = screen.getAllByRole("button", { name: "Settle" }).filter((button) => button.textContent === "")
    expect(rowButtons).toHaveLength(1)
  })
})
