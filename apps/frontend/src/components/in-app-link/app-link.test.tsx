import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import * as notificationsSettingsModule from "@/components/settings/notifications-settings"
import * as scheduleSettingsModule from "@/components/settings/schedule-settings"
import * as quietHoursModule from "@/components/settings/quiet-hours-setting"
import { SettingsProvider } from "@/contexts"
import * as workspaceStore from "@/stores/workspace-store"
import * as workspacesModule from "@/hooks/use-workspaces"

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}

function renderMarkdown(content: string, route = "/w/ws_1/s/stream_here?m=msg_1") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route
            path="/w/:workspaceId/*"
            element={
              <SettingsProvider>
                <MarkdownContent content={content} />
                <SettingsDialog />
              </SettingsProvider>
            }
          />
          <Route path="/outside" element={<MarkdownContent content={content} />} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("app: links in markdown", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(workspaceStore, "useWorkspaceStreams").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceUsers").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceDmPeers").mockReturnValue([])
    vi.spyOn(workspacesModule, "useCurrentWorkspaceUser").mockReturnValue(null)
    vi.spyOn(notificationsSettingsModule, "NotificationsSettings").mockImplementation(() => (
      <div>Notifications panel</div>
    ))
    vi.spyOn(scheduleSettingsModule, "ScheduleSettings").mockImplementation(() => <div>Schedule panel</div>)
    vi.spyOn(quietHoursModule, "QuietHoursSetting").mockImplementation(() => <div>Quiet hours panel</div>)
  })

  it("should open the settings dialog on its tab over the current view when the chip is clicked", async () => {
    renderMarkdown("Change it in [Notifications](app:settings/notifications).")

    await userEvent.click(screen.getByRole("link", { name: "Notifications" }))

    expect(await screen.findByText("Notifications panel")).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent("/w/ws_1/s/stream_here?m=msg_1&settings=notifications")
  })

  it("should navigate to a workspace page when the chip is clicked", async () => {
    renderMarkdown("Browse it in [Memory](app:memory).")

    await userEvent.click(screen.getByRole("link", { name: "Memory" }))

    expect(screen.getByTestId("location")).toHaveTextContent(/^\/w\/ws_1\/memory$/)
  })

  it("should render an unknown destination as plain text", () => {
    renderMarkdown("Open [the moon](app:moon) now.")

    expect(screen.queryByRole("link", { name: "the moon" })).toBeNull()
    expect(screen.getByText("the moon").tagName).toBe("SPAN")
  })

  it("should open settings over the current view when a same-origin /go link is clicked", async () => {
    renderMarkdown(`Change it in [Notifications](${window.location.origin}/go/settings/notifications).`)

    await userEvent.click(screen.getByRole("link", { name: "Notifications" }))

    expect(await screen.findByText("Notifications panel")).toBeVisible()
    expect(screen.getByTestId("location")).toHaveTextContent("/w/ws_1/s/stream_here?m=msg_1&settings=notifications")
  })

  it("should open a page in the current workspace when a same-origin /go link is clicked", async () => {
    renderMarkdown(`Browse it in [Memory](${window.location.origin}/go/memory).`)

    await userEvent.click(screen.getByRole("link", { name: "Memory" }))

    expect(screen.getByTestId("location")).toHaveTextContent(/^\/w\/ws_1\/memory$/)
  })
})
