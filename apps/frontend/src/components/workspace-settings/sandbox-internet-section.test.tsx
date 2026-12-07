import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { WORKSPACE_PERMISSION_SCOPES, type WorkspaceSettings, type WorkspacePermissionSlug } from "@threahq/types"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceSettingsApi } from "@/api"
import { clearWorkspaceMetadata, seedWorkspaceSettings } from "@/test/workspace-rows"
import { SandboxInternetSection } from "./sandbox-internet-section"

async function renderSection(viewerPermissions: WorkspacePermissionSlug[], sandboxInternet: boolean) {
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions)
  await seedWorkspaceSettings("ws_1", { sandboxInternet })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SandboxInternetSection workspaceId="ws_1" />
    </QueryClientProvider>
  )
}

describe("SandboxInternetSection", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await clearWorkspaceMetadata()
  })

  it("an admin turns sandbox internet off", async () => {
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ sandboxInternet: false } as WorkspaceSettings)
    await renderSection([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], true)

    const toggle = screen.getByRole("switch", { name: "Sandbox internet access" })
    // The switch stays disabled until the stored settings resolve.
    await waitFor(() => expect(toggle).toBeEnabled())
    await userEvent.setup().click(toggle)

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { sandboxInternet: false }))
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
  })

  it("a member sees the stored setting, disabled, with the reason", async () => {
    await renderSection([], false)

    const toggle = screen.getByRole("switch", { name: "Sandbox internet access" })
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"))
    expect({
      disabled: toggle.hasAttribute("disabled"),
      reason: screen.queryByText("Only workspace admins can change this.") !== null,
    }).toEqual({ disabled: true, reason: true })
  })
})
