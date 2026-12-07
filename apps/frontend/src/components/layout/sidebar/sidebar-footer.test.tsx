import type { ReactNode } from "react"
import { User as UserIcon } from "lucide-react"
import { describe, expect, it, beforeEach, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { User } from "@threahq/types"
import { render, screen, userEvent, spyOnExport } from "@/test"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the real offline read path
import { db } from "@/db"
import { resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { SidebarFooter } from "./sidebar-footer"
import * as authModule from "@/auth"
import * as contextsModule from "@/contexts"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as drawerModule from "@/components/ui/drawer"

const logout = vi.fn()
const updatePreference = vi.fn()
const openSettings = vi.fn()
const collapseOnMobile = vi.fn()
const isTouch = { value: true }

function renderWithRouter(ui: React.ReactElement, queryClient?: QueryClient) {
  const client = queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  )
}

const currentUserFixture = {
  id: "user_1",
  workspaceId: "workspace_1",
  workosUserId: "workos_user_1",
  email: "kris@example.com",
  role: "member",
  slug: "kris",
  name: "Kris",
  description: null,
  avatarUrl: null,
  timezone: "Europe/Stockholm",
  locale: "en-SE",
  pronouns: null,
  phone: null,
  githubUsername: null,
  statusEmoji: null,
  statusText: null,
  statusExpiresAt: null,
  statusPausesNotifications: false,
  notificationsPausedUntil: null,
  notificationsPausedIndefinitely: false,
  setupCompleted: true,
  joinedAt: "2026-03-03T10:00:00Z",
} satisfies User

describe("SidebarFooter", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.workspaceMetadata.clear()
    resetWorkspaceStoreCache()
    logout.mockReset()
    openSettings.mockReset()
    collapseOnMobile.mockReset()
    updatePreference.mockReset()
    isTouch.value = true

    vi.spyOn(authModule, "useAuth").mockReturnValue({
      logout,
    } as unknown as ReturnType<typeof authModule.useAuth>)

    vi.spyOn(contextsModule, "useSettings").mockReturnValue({
      openSettings,
    } as unknown as ReturnType<typeof contextsModule.useSettings>)

    vi.spyOn(contextsModule, "useSidebar").mockReturnValue({
      collapseOnMobile,
      registerOpenMenu: vi.fn(() => () => {}),
    } as unknown as ReturnType<typeof contextsModule.useSidebar>)

    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { theme: "system" },
      updatePreference,
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)

    vi.spyOn(inputModeModule, "useInputMode").mockImplementation(() => (isTouch.value ? "touch" : "mouse"))

    // The footer mounts useStatusAutoExpiry and useNotificationPauseAutoExpiry,
    // which resolve their mutations through the services context the unit
    // harness doesn't provide.
    vi.spyOn(useWorkspacesModule, "useClearStatus").mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useWorkspacesModule.useClearStatus>)
    vi.spyOn(useWorkspacesModule, "useResumeNotifications").mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useWorkspacesModule.useResumeNotifications>)

    spyOnExport(drawerModule, "Drawer").mockReturnValue((({
      open,
      children,
    }: {
      open: boolean
      children: ReactNode
    }) => (open ? <div>{children}</div> : null)) as unknown as typeof drawerModule.Drawer)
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
  })

  it("opens the mobile account drawer on tap and exposes the same actions", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    // The identity card at the top of the menu is the status affordance (no
    // status set in this fixture, so it invites the user to set one).
    expect(screen.getByRole("button", { name: "Set a status" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "AI usage" })).toHaveAttribute("href", "/w/workspace_1/admin/ai-usage")
    expect(screen.getByRole("link", { name: "App status" })).toHaveAttribute("href", "/w/workspace_1/app-status")
    expect(screen.getByRole("link", { name: "User guide" })).toHaveAttribute("href", "https://threa.io/guide")

    // No restore callback provided → no Getting started row.
    expect(screen.queryByText("Getting started")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Settings" }))

    // Settings opens the overview; Profile has its own row.
    expect(openSettings).toHaveBeenCalledWith()
    expect(collapseOnMobile).toHaveBeenCalled()
  })

  it("offers a Getting started row that restores the dismissed checklist", async () => {
    const user = userEvent.setup()
    const onShowGettingStarted = vi.fn()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        onShowGettingStarted={onShowGettingStarted}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))
    await user.click(screen.getByText("Getting started"))

    expect(onShowGettingStarted).toHaveBeenCalled()
  })

  it("opens the create drawer from the New button and exposes every stream flavor", async () => {
    const user = userEvent.setup()
    const onCreateScratchpad = vi.fn()
    const onCreateChannel = vi.fn()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={onCreateScratchpad}
        onCreateChannel={onCreateChannel}
        scratchpadAddMenuActions={[
          { id: "new-scratchpad", label: "New Scratchpad", icon: UserIcon, onSelect: onCreateScratchpad },
          { id: "new-quick-note", label: "New Quick Note", icon: UserIcon, onSelect: vi.fn() },
        ]}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: "New" }))

    // The provided scratchpad flavors plus the appended channel creator.
    expect(screen.getByText("New Scratchpad")).toBeInTheDocument()
    expect(screen.getByText("New Quick Note")).toBeInTheDocument()
    expect(screen.queryByText("New Doc")).not.toBeInTheDocument()
    await user.click(screen.getByText("New Channel"))
    expect(onCreateChannel).toHaveBeenCalled()
  })

  it.each(["touch", "mouse"] as const)("should offer New Doc on %s and close after selection", async (mode) => {
    isTouch.value = mode === "touch"
    const user = userEvent.setup()
    const onCreateDoc = vi.fn()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateDoc={onCreateDoc}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: "New" }))
    await user.click(screen.getByText("New Doc"))

    expect(onCreateDoc).toHaveBeenCalledOnce()
    expect(screen.queryByText("New Doc")).not.toBeInTheDocument()
  })

  it("should leave New Channel out of the create drawer when the viewer cannot create channels", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateDoc={vi.fn()}
        scratchpadAddMenuActions={[
          { id: "new-scratchpad", label: "New Scratchpad", icon: UserIcon, onSelect: vi.fn() },
          { id: "new-quick-note", label: "New Quick Note", icon: UserIcon, onSelect: vi.fn() },
        ]}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: "New" }))

    expect({
      scratchpad: screen.queryByText("New Scratchpad") !== null,
      quickNote: screen.queryByText("New Quick Note") !== null,
      channel: screen.queryByText("New Channel") !== null,
      doc: screen.queryByText("New Doc") !== null,
    }).toEqual({ scratchpad: true, quickNote: true, channel: false, doc: true })
  })

  it("opens the desktop dropdown from the account row trigger", async () => {
    isTouch.value = false
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))
    await user.click(screen.getByText("Profile"))

    expect(openSettings).toHaveBeenCalledWith("profile")
  })

  it("offers one Settings entry that opens the settings window", async () => {
    isTouch.value = false
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))
    const workspaceEntry = screen.queryByText("Workspace settings")
    await user.click(screen.getByText("Settings"))

    expect({ workspaceEntry, opened: openSettings.mock.calls }).toEqual({ workspaceEntry: null, opened: [[]] })
  })

  it("surfaces a do-not-disturb label in the account header when notifications are paused", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={{
          id: "user_1",
          workspaceId: "workspace_1",
          workosUserId: "workos_user_1",
          email: "kris@example.com",
          role: "member",
          slug: "kris",
          name: "Kris",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en-SE",
          pronouns: null,
          phone: null,
          githubUsername: null,
          statusEmoji: null,
          statusText: null,
          statusExpiresAt: null,
          statusPausesNotifications: false,
          notificationsPausedUntil: null,
          notificationsPausedIndefinitely: true,
          setupCompleted: true,
          joinedAt: "2026-03-03T10:00:00Z",
        }}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    // The pause label appears both in the identity header and on the account
    // menu's resume entry's description line.
    expect(screen.getAllByText(/Notifications paused/i).length).toBeGreaterThan(0)
    // While paused, the menu offers a one-tap resume rather than a pause entry.
    expect(screen.getByText("Resume notifications")).toBeInTheDocument()
  })

  it("links platform admins to the admin portal in a new tab", async () => {
    const user = userEvent.setup()
    await db.workspaceMetadata.put({
      id: "workspace_1",
      workspaceId: "workspace_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      viewerIsPlatformAdmin: true,
      _cachedAt: 1,
    })

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    const link = await screen.findByRole("link", { name: "Admin portal" })
    // The dev/test fallback of getAdminPortalUrl (vitest runs with DEV=true).
    expect(link).toHaveAttribute("href", "http://localhost:3004")
    expect(link).toHaveAttribute("target", "_blank")
  })

  it("hides the admin portal entry from non-admins", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={{
          id: "user_1",
          workspaceId: "workspace_1",
          workosUserId: "workos_user_1",
          email: "pierre@example.com",
          role: "member",
          slug: "pierre",
          name: "Pierre",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en-SE",
          pronouns: null,
          phone: null,
          githubUsername: null,
          statusEmoji: null,
          statusText: null,
          statusExpiresAt: null,
          statusPausesNotifications: false,
          notificationsPausedUntil: null,
          notificationsPausedIndefinitely: false,
          setupCompleted: true,
          joinedAt: "2026-03-03T10:00:00Z",
        }}
      />
    )

    await user.click(screen.getByRole("button", { name: /pierre/i }))

    expect(screen.queryByText("Admin portal")).not.toBeInTheDocument()
  })

  it("offers a pause-notifications entry in the account menu when not paused", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    expect(screen.getByText("Pause notifications")).toBeInTheDocument()
    expect(screen.queryByText("Resume notifications")).not.toBeInTheDocument()
  })
  it("keeps appearance and sidebar customization in the account menu, picking a theme through the split row", async () => {
    const user = userEvent.setup()
    const onEditLayout = vi.fn()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        onEditLayout={onEditLayout}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    expect(screen.getByText("Customize sidebar")).toBeInTheDocument()
    expect(screen.getByText("Appearance")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Appearance options" }))
    await user.click(screen.getByRole("menuitemradio", { name: "Dark" }))

    expect(updatePreference).toHaveBeenCalledWith("theme", "dark")
  })

  it("cycles to the next theme when the appearance row itself is picked on mouse input", async () => {
    isTouch.value = false
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        onEditLayout={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))
    await user.click(screen.getByRole("menuitem", { name: "AppearanceSystem" }))

    expect(updatePreference).toHaveBeenCalledWith("theme", "light")
  })

  it("hides the customize-sidebar row when there is no layout to edit", async () => {
    const user = userEvent.setup()

    renderWithRouter(
      <SidebarFooter
        workspaceId="workspace_1"
        onCreateScratchpad={vi.fn()}
        onCreateChannel={vi.fn()}
        currentUser={currentUserFixture}
      />
    )

    await user.click(screen.getByRole("button", { name: /kris/i }))

    expect(screen.queryByText("Customize sidebar")).not.toBeInTheDocument()
  })
})
