import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  WORKSPACE_PERMISSION_SCOPES,
  type WorkspaceBootstrap,
  type WorkspaceSettings,
  type WorkspacePermissionSlug,
} from "@threahq/types"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { storeViewerPermissions } from "@/test/workspace-rows"
import { workspaceSettingsApi } from "@/api"
import { BillingTimezoneSection } from "./billing-timezone-section"

async function seedBootstrap(
  queryClient: QueryClient,
  viewerPermissions: WorkspacePermissionSlug[],
  billingTimezone: string
) {
  await storeViewerPermissions("ws_1", viewerPermissions)
  queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
    workspaceSettings: { billingTimezone } as WorkspaceSettings,
  } as unknown as WorkspaceBootstrap)
}

function renderSection(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <BillingTimezoneSection workspaceId="ws_1" />
    </QueryClientProvider>
  )
}

async function pickZone(user: ReturnType<typeof userEvent.setup>, zone: RegExp) {
  await user.click(await screen.findByRole("combobox"))
  await user.click(screen.getByPlaceholderText("Search time zones"))
  await user.paste(zone.source.replace(/\\/g, ""))
  const matches = await screen.findAllByText(zone)
  await user.click(matches[matches.length - 1])
}

describe("BillingTimezoneSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("reflects an admin's pick immediately, before the save resolves", async () => {
    const queryClient = new QueryClient()
    await seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], "UTC")
    vi.spyOn(workspaceSettingsApi, "update").mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()

    renderSection(queryClient)
    await pickZone(user, /Asia\/Tokyo/)

    await waitFor(() => expect(screen.getByRole("combobox")).toHaveTextContent(/Asia\/Tokyo/))
  })

  it("rolls back to the stored zone when the save fails", async () => {
    const queryClient = new QueryClient()
    await seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], "UTC")
    const update = vi.spyOn(workspaceSettingsApi, "update").mockRejectedValue(new Error("nope"))
    const user = userEvent.setup()

    renderSection(queryClient)
    await pickZone(user, /Asia\/Tokyo/)

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { billingTimezone: "Asia/Tokyo" }))
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveTextContent(/UTC/))
  })
})
