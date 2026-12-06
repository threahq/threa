import { Archive, Settings } from "lucide-react"
import { useRef, type ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { toast } from "sonner"
import { act, fireEvent, render, screen, userEvent, waitFor, spyOnExport } from "@/test"
import {
  SidebarActionContextMenu,
  SidebarActionDrawer,
  SidebarActionMenu,
  type SidebarActionItem,
} from "./sidebar-actions"
import { getEmojiArtUrl } from "@threahq/types"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import * as contextsModule from "@/contexts"
import * as relativeTimeModule from "@/components/relative-time"
import * as drawerModule from "@/components/ui/drawer"

const openMenuClosers: Array<() => void> = []
const registerOpenMenu = vi.fn((close: () => void) => {
  openMenuClosers.push(close)
  return () => {
    openMenuClosers.splice(openMenuClosers.indexOf(close), 1)
  }
})

function renderWithRouter(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

function ContextMenuHarness({ actions }: { actions: SidebarActionItem[] }) {
  const ref = useRef<HTMLAnchorElement>(null)
  return (
    <SidebarActionContextMenu actions={actions} focusRef={ref}>
      <a ref={ref} href="/row" data-testid="row">
        Row
      </a>
    </SidebarActionContextMenu>
  )
}

describe("sidebar-actions", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    registerOpenMenu.mockClear()
    openMenuClosers.length = 0

    vi.spyOn(contextsModule, "useOptionalSidebarControls").mockReturnValue({
      registerOpenMenu,
    } as unknown as ReturnType<typeof contextsModule.useOptionalSidebarControls>)

    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((({
      date,
      className,
    }: {
      date: string
      className?: string
    }) => <span className={className}>{date}</span>) as unknown as typeof relativeTimeModule.RelativeTime)

    spyOnExport(drawerModule, "Drawer").mockReturnValue((({
      open,
      children,
    }: {
      open: boolean
      children: ReactNode
    }) => (
      <div data-testid="drawer-root" data-state={open ? "open" : "closed"}>
        {open ? children : null}
      </div>
    )) as unknown as typeof drawerModule.Drawer)
    spyOnExport(drawerModule, "DrawerContent").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerContent)
    spyOnExport(drawerModule, "DrawerDescription").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerDescription)
    spyOnExport(drawerModule, "DrawerTitle").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerTitle)

    vi.spyOn(toast, "error").mockImplementation(() => "" as unknown as ReturnType<typeof toast.error>)
  })

  describe("SidebarActionMenu", () => {
    it("renders the desktop trigger and menu actions", async () => {
      const user = userEvent.setup()
      const onSelect = vi.fn()
      const actions: SidebarActionItem[] = [
        {
          id: "settings",
          label: "Settings",
          icon: Settings,
          onSelect,
        },
      ]

      renderWithRouter(<SidebarActionMenu actions={actions} ariaLabel="Stream actions" />)

      await user.click(screen.getByRole("button", { name: "Stream actions" }))
      await user.click(screen.getByText("Settings"))

      expect(onSelect).toHaveBeenCalled()
    })

    it("draws an action's emoji as its image", async () => {
      const user = userEvent.setup()
      const actions: SidebarActionItem[] = [
        { id: "label", label: "Hardware", icon: Settings, emoji: "💻", onSelect: vi.fn() },
      ]

      render(
        <MemoryRouter>
          <EmojiProvider emojis={[]} workspaceId="ws_1">
            <SidebarActionMenu actions={actions} ariaLabel="Stream actions" />
          </EmojiProvider>
        </MemoryRouter>
      )
      await user.click(screen.getByRole("button", { name: "Stream actions" }))
      const item = await screen.findByRole("menuitem", { name: /Hardware/ })

      const img = item.querySelector("img")
      expect({ src: img?.getAttribute("src"), alt: img?.getAttribute("alt") }).toEqual({
        src: getEmojiArtUrl("ws_1", "💻"),
        alt: "💻",
      })
    })

    it("registers while open and closes when the sidebar dismisses its menus", async () => {
      const user = userEvent.setup()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect: vi.fn() }]

      renderWithRouter(<SidebarActionMenu actions={actions} ariaLabel="Stream actions" />)
      expect(openMenuClosers).toHaveLength(0)

      await user.click(screen.getByRole("button", { name: "Stream actions" }))
      await screen.findByRole("menu")
      expect(openMenuClosers).toHaveLength(1)

      act(() => openMenuClosers[0]())

      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument())
      expect(openMenuClosers).toHaveLength(0)
    })

    it("opens outside the sidebar shell, where there is no menu registry", async () => {
      vi.spyOn(contextsModule, "useOptionalSidebarControls").mockReturnValue(null)
      const user = userEvent.setup()
      const onSelect = vi.fn()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect }]

      renderWithRouter(<SidebarActionMenu actions={actions} ariaLabel="Conversation actions" />)

      await user.click(screen.getByRole("button", { name: "Conversation actions" }))
      await user.click(screen.getByText("Settings"))

      expect(onSelect).toHaveBeenCalled()
    })

    it("leaves focus where the selected action put it", async () => {
      const user = userEvent.setup()
      // Deferred like the real thing: the composer focuses once the action's navigation has rendered it.
      const actions: SidebarActionItem[] = [
        { id: "new", label: "New", icon: Settings, onSelect: () => void setTimeout(() => composer().focus(), 0) },
      ]
      const composer = () => screen.getByRole("textbox")

      renderWithRouter(
        <>
          <SidebarActionMenu actions={actions} ariaLabel="Create" />
          <input aria-label="Composer" />
        </>
      )

      await user.click(screen.getByRole("button", { name: "Create" }))
      await user.click(screen.getByText("New"))
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument())
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)))

      expect(composer()).toHaveFocus()
    })

    it("returns focus to the trigger when the selected action took none", async () => {
      const user = userEvent.setup()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect: vi.fn() }]

      renderWithRouter(<SidebarActionMenu actions={actions} ariaLabel="Stream actions" />)

      await user.click(screen.getByRole("button", { name: "Stream actions" }))
      await user.click(screen.getByText("Settings"))

      await waitFor(() => expect(screen.getByRole("button", { name: "Stream actions" })).toHaveFocus())
    })
  })

  describe("SidebarActionContextMenu", () => {
    it("opens on right-click and runs the selected action", async () => {
      const user = userEvent.setup()
      const onSelect = vi.fn()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect }]

      renderWithRouter(
        <SidebarActionContextMenu actions={actions}>
          <div>Stream row</div>
        </SidebarActionContextMenu>
      )

      fireEvent.contextMenu(screen.getByText("Stream row"))

      await user.click(await screen.findByText("Settings"))

      expect(onSelect).toHaveBeenCalled()
      expect(registerOpenMenu).toHaveBeenCalled()
    })

    it("should ignore the release of the right button that opened the menu when it lands on an item", async () => {
      const user = userEvent.setup()
      const onSelect = vi.fn()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect }]

      renderWithRouter(
        <SidebarActionContextMenu actions={actions}>
          <div>Stream row</div>
        </SidebarActionContextMenu>
      )

      fireEvent.contextMenu(screen.getByText("Stream row"), { buttons: 2 })
      const item = await screen.findByRole("menuitem", { name: "Settings" })
      fireEvent.pointerUp(item, { button: 2 })

      expect(onSelect).not.toHaveBeenCalled()
      await user.click(screen.getByRole("menuitem", { name: "Settings" }))
      expect(onSelect).toHaveBeenCalled()
    })

    it("closes when the sidebar dismisses its menus", async () => {
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect: vi.fn() }]

      renderWithRouter(
        <SidebarActionContextMenu actions={actions}>
          <div>Stream row</div>
        </SidebarActionContextMenu>
      )

      fireEvent.contextMenu(screen.getByText("Stream row"))
      expect(await screen.findByText("Settings")).toBeInTheDocument()
      expect(openMenuClosers).toHaveLength(1)

      act(() => openMenuClosers[0]())

      expect(screen.queryByText("Settings")).not.toBeInTheDocument()
      expect(openMenuClosers).toHaveLength(0)
      expect(screen.getByText("Stream row")).toBeInTheDocument()
    })

    it("renders children untouched when disabled", () => {
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect: vi.fn() }]

      renderWithRouter(
        <SidebarActionContextMenu actions={actions} disabled>
          <div>Stream row</div>
        </SidebarActionContextMenu>
      )

      fireEvent.contextMenu(screen.getByText("Stream row"))

      expect(screen.queryByText("Settings")).not.toBeInTheDocument()
    })

    it("restores focus to the row element when the menu closes", async () => {
      const user = userEvent.setup()
      const actions: SidebarActionItem[] = [{ id: "settings", label: "Settings", icon: Settings, onSelect: vi.fn() }]

      renderWithRouter(<ContextMenuHarness actions={actions} />)

      fireEvent.contextMenu(screen.getByTestId("row"))
      await screen.findByText("Settings")

      await user.keyboard("{Escape}")

      await waitFor(() => expect(screen.getByTestId("row")).toHaveFocus())
    })

    it("renders children untouched when there are no actions", () => {
      renderWithRouter(
        <SidebarActionContextMenu actions={[]}>
          <div>Stream row</div>
        </SidebarActionContextMenu>
      )

      fireEvent.contextMenu(screen.getByText("Stream row"))

      expect(screen.getByText("Stream row")).toBeInTheDocument()
      expect(registerOpenMenu).not.toHaveBeenCalled()
    })
  })

  describe("SidebarActionDrawer", () => {
    it("renders the stream preview and closes before invoking the selected action", async () => {
      const user = userEvent.setup()
      const onOpenChange = vi.fn()
      const onArchive = vi.fn()

      renderWithRouter(
        <SidebarActionDrawer
          streamName="General"
          title="Actions for General"
          description="Choose an action for this stream."
          open={true}
          onOpenChange={onOpenChange}
          actions={[
            {
              id: "archive",
              label: "Archive",
              icon: Archive,
              onSelect: onArchive,
              variant: "destructive",
            },
          ]}
          preview={{
            authorName: "Ariadne",
            content: "Latest update from the stream",
            createdAt: "2026-03-03T10:00:00Z",
          }}
        />
      )

      expect(screen.getByText("General")).toBeInTheDocument()
      expect(screen.getByText("Ariadne")).toBeInTheDocument()
      expect(screen.getByText("Latest update from the stream")).toBeInTheDocument()

      await user.click(screen.getByRole("button", { name: "Archive" }))

      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(onArchive).toHaveBeenCalled()
    })

    it("renders a custom header when provided", () => {
      renderWithRouter(
        <SidebarActionDrawer
          open={true}
          onOpenChange={vi.fn()}
          actions={[]}
          title="Account menu"
          description="Choose an account action."
          header={<div>Signed in as Kris</div>}
        />
      )

      expect(screen.getByText("Signed in as Kris")).toBeInTheDocument()
    })

    it("keeps preview-only drawers mounted while closing", () => {
      renderWithRouter(
        <SidebarActionDrawer
          open={false}
          onOpenChange={vi.fn()}
          actions={[]}
          streamName="Taylor"
          title="Actions for Taylor"
          description="Choose an action for this stream."
          preview={{
            content: "No messages yet",
          }}
        />
      )

      expect(screen.getByTestId("drawer-root")).toHaveAttribute("data-state", "closed")
    })

    it("renders link actions as anchors", () => {
      renderWithRouter(
        <SidebarActionDrawer
          open={true}
          onOpenChange={vi.fn()}
          actions={[
            {
              id: "ai-usage",
              label: "AI Usage",
              icon: Archive,
              href: "/w/workspace_1/admin/ai-usage",
            },
          ]}
          title="Account menu"
          description="Choose an account action."
        />
      )

      expect(screen.getByRole("link", { name: "AI Usage" })).toHaveAttribute("href", "/w/workspace_1/admin/ai-usage")
    })

    it("surfaces async action failures", async () => {
      const user = userEvent.setup()
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
      const error = new Error("Archive failed")

      renderWithRouter(
        <SidebarActionDrawer
          open={true}
          onOpenChange={vi.fn()}
          actions={[
            {
              id: "archive",
              label: "Archive",
              icon: Archive,
              onSelect: vi.fn().mockRejectedValue(error),
            },
          ]}
        />
      )

      await user.click(screen.getByRole("button", { name: "Archive" }))

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith("Archive failed")
        expect(consoleErrorSpy).toHaveBeenCalledWith('Sidebar action "archive" failed:', error)
      })

      consoleErrorSpy.mockRestore()
    })
  })
})
