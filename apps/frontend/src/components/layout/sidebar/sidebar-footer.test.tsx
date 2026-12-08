import type { ReactNode } from "react"
import { User as UserIcon } from "lucide-react"
import { describe, expect, it, beforeEach, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { User } from "@threahq/types"
import { render, screen, userEvent, spyOnExport } from "@/test"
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
  beforeEach(() => {
    vi.restoreAllMocks()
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
})
