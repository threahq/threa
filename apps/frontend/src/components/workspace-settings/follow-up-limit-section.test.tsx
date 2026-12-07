import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { WORKSPACE_PERMISSION_SCOPES, type WorkspaceSettings, type WorkspacePermissionSlug } from "@threahq/types"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceSettingsApi } from "@/api"
import { useWorkspaceSettings } from "@/stores/workspace-store"
import { clearWorkspaceMetadata, seedWorkspaceSettings } from "@/test/workspace-rows"
import { FollowUpLimitSection } from "./follow-up-limit-section"

async function seedSettings(viewerPermissions: WorkspacePermissionSlug[], maxPendingFollowUps: number) {
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions)
  await seedWorkspaceSettings("ws_1", { maxPendingFollowUps })
}

/** Shows what the store holds, so a test can tell a broadcast has reached the section's readers. */
function StoredLimitProbe() {
  return <output data-testid="stored-limit">{useWorkspaceSettings("ws_1")?.maxPendingFollowUps}</output>
}

function renderSection() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <FollowUpLimitSection workspaceId="ws_1" />
      <StoredLimitProbe />
    </QueryClientProvider>
  )
}

/** The field stays disabled until the stored settings resolve. */
async function editableInput() {
  const input = screen.getByLabelText("Follow-up limit")
  await waitFor(() => expect(input).toBeEnabled())
  return input
}

describe("FollowUpLimitSection", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await clearWorkspaceMetadata()
  })

  it("saves a raised limit on blur when an admin edits it", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 10)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ maxPendingFollowUps: 25 } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    const input = await editableInput()
    await user.clear(input)
    await user.type(input, "25")
    await user.tab()

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { maxPendingFollowUps: 25 }))
    expect(input).toHaveAccessibleDescription(expect.stringContaining("follow-ups"))
  })

  it("keeps an out-of-range value in the field with the range it must be in, without saving", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 10)
    const update = vi.spyOn(workspaceSettingsApi, "update")
    const user = userEvent.setup()

    renderSection()
    const input = await editableInput()
    await user.clear(input)
    await user.type(input, "9999")
    await user.tab()

    expect({
      saved: update.mock.calls.length,
      value: (input as HTMLInputElement).value,
      error: screen.getByRole("alert").textContent,
    }).toEqual({ saved: 0, value: "9999", error: "Enter a whole number from 1 to 100." })
  })

  it("does not clobber an in-progress edit when a settings broadcast lands", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 10)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ maxPendingFollowUps: 25 } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    const input = await editableInput()
    await user.clear(input)
    await user.type(input, "25")

    // A concurrent admin's save arrives while this field is focused mid-edit;
    // waiting for the probe means the section re-rendered with it, so the guard is actually exercised.
    await act(() => seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 30))
    await waitFor(() => expect(screen.getByTestId("stored-limit")).toHaveTextContent("30"))

    // Keystrokes survive the broadcast; blur commits the user's own value.
    expect(input).toHaveValue(25)
    await user.tab()
    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { maxPendingFollowUps: 25 }))
  })

  it("reflects a broadcast on a focused-but-unedited field without saving the stale value", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 10)
    const update = vi.spyOn(workspaceSettingsApi, "update")
    const user = userEvent.setup()

    renderSection()
    const input = await editableInput()
    await user.click(input) // focus, no keystrokes

    // Another admin's save lands while the field is merely focused. An unedited
    // field reflects the new value (a focus-only guard would freeze it at 10).
    await act(() => seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 30))
    await waitFor(() => expect(input).toHaveValue(30))

    await user.tab()
    // Blurring an untouched field must not stomp the concurrent change back to 10.
    expect(update).not.toHaveBeenCalled()
    expect(input).toHaveValue(30)
  })

  it("does not save when the value is unchanged", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], 10)
    const update = vi.spyOn(workspaceSettingsApi, "update")
    const user = userEvent.setup()

    renderSection()
    const input = await editableInput()
    await user.click(input)
    await user.tab()

    expect(update).not.toHaveBeenCalled()
  })

  it("shows the value read-only to a non-admin", async () => {
    await seedSettings([], 15)

    renderSection()

    await screen.findByText("15 follow-ups")
    expect({
      input: screen.queryByRole("spinbutton"),
      reason: screen.queryByText("Only workspace admins can change this.") !== null,
    }).toEqual({ input: null, reason: true })
  })
})
