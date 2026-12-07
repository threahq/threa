import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { WORKSPACE_PERMISSION_SCOPES, type WorkspaceSettings, type WorkspacePermissionSlug } from "@threahq/types"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceSettingsApi } from "@/api"
import { clearWorkspaceMetadata, seedWorkspaceSettings } from "@/test/workspace-rows"
import { BillingTimezoneSection } from "./billing-timezone-section"

async function seedSettings(viewerPermissions: WorkspacePermissionSlug[], billingTimezone?: string) {
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions)
  await seedWorkspaceSettings("ws_1", billingTimezone === undefined ? {} : { billingTimezone })
}

function renderSection() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BillingTimezoneSection workspaceId="ws_1" />
    </QueryClientProvider>
  )
}

/**
 * Open the picker and choose a zone. The picker also offers the device zone as a
 * quick-pick row, so a label can appear twice when the runner's own zone is the
 * one being picked; the trailing match is always the list item. The picker stays
 * disabled until the stored settings resolve.
 */
async function pickZone(user: ReturnType<typeof userEvent.setup>, zone: RegExp) {
  await waitFor(() => expect(screen.getByRole("combobox")).toBeEnabled())
  await user.click(screen.getByRole("combobox"))
  await user.click(screen.getByPlaceholderText("Search time zones"))
  await user.paste(zone.source.replace(/\\/g, ""))
  const matches = await screen.findAllByText(zone)
  await user.click(matches[matches.length - 1])
}

describe("BillingTimezoneSection", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await clearWorkspaceMetadata()
  })

  it("saves the zone an admin picks", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], "UTC")
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ billingTimezone: "Europe/Stockholm" } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    await pickZone(user, /Europe\/Stockholm/)

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { billingTimezone: "Europe/Stockholm" }))
  })

  it("reflects an admin's pick immediately, before the save resolves", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], "UTC")
    // Never resolves: the displayed zone must come from the optimistic write,
    // not from the server round-trip.
    vi.spyOn(workspaceSettingsApi, "update").mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()

    renderSection()
    await pickZone(user, /Asia\/Tokyo/)

    await waitFor(() => expect(screen.getByRole("combobox")).toHaveTextContent(/Asia\/Tokyo/))
  })

  it("rolls back to the stored zone when the save fails", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], "UTC")
    const update = vi.spyOn(workspaceSettingsApi, "update").mockRejectedValue(new Error("nope"))
    const user = userEvent.setup()

    renderSection()
    await pickZone(user, /Asia\/Tokyo/)

    // Assert the save was actually attempted, else the trailing UTC below would
    // pass just as well for a picker that never fired at all.
    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { billingTimezone: "Asia/Tokyo" }))
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveTextContent(/UTC/))
  })

  it("shows the zone read-only to a non-admin", async () => {
    await seedSettings([], "Europe/Stockholm")

    renderSection()

    expect(await screen.findByText(/Europe\/Stockholm/)).toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
  })

  it("falls back to the code default when the workspace has stored no zone", async () => {
    await seedSettings([])

    renderSection()

    expect(await screen.findByText(/UTC/)).toBeInTheDocument()
  })
})
