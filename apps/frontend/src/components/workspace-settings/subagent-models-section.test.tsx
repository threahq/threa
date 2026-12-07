import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  DEFAULT_SUBAGENT_MODELS,
  SUBAGENT_MODEL_CATALOG,
  WORKSPACE_PERMISSION_SCOPES,
  type WorkspacePermissionSlug,
  type WorkspaceSettings,
} from "@threahq/types"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceSettingsApi } from "@/api"
import { clearWorkspaceMetadata, seedWorkspaceSettings } from "@/test/workspace-rows"
import { SubagentModelsSection } from "./subagent-models-section"

const PREMIUM = SUBAGENT_MODEL_CATALOG.find((entry) => entry.tier === "premium")!

async function seedSettings(viewerPermissions: WorkspacePermissionSlug[], subagentModels: string[]) {
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions)
  await seedWorkspaceSettings("ws_1", { subagentModels })
}

function renderSection({ open = true } = {}) {
  const result = render(
    <QueryClientProvider client={new QueryClient()}>
      <SubagentModelsSection workspaceId="ws_1" />
    </QueryClientProvider>
  )
  if (open) fireEvent.click(screen.getByRole("button", { name: /Workspace subagent models/ }))
  return result
}

/** An admin's boxes stay disabled until the stored settings resolve. */
async function waitForEditable() {
  await waitFor(() => expect(screen.getByLabelText(new RegExp(PREMIUM.label))).toBeEnabled())
}

describe("SubagentModelsSection", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await clearWorkspaceMetadata()
  })

  it("folds the price list behind a count of allowed models", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)

    renderSection({ open: false })

    expect({
      summary: screen.getByRole("button", { name: /Workspace subagent models/ }).textContent,
      prices: screen.queryByText(/per 1M tokens/),
    }).toEqual({
      summary: `Workspace subagent models${DEFAULT_SUBAGENT_MODELS.length} of ${SUBAGENT_MODEL_CATALOG.length} models allowed`,
      prices: null,
    })
  })

  it("shows every catalog model with its rates and marks the premium tier opt-in", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)

    renderSection()

    for (const entry of SUBAGENT_MODEL_CATALOG) {
      expect(screen.getByLabelText(new RegExp(entry.label))).toBeInTheDocument()
    }
    expect(screen.getByText(/\$2\.50 in · \$15\.00 out per 1M tokens/)).toBeInTheDocument()
    expect(screen.getAllByText(/can only run in one region/).map((row) => row.textContent)).toEqual([
      "$0.10 in · $0.50 out per 1M tokens · can only run in one region",
    ])
    expect(screen.getAllByText("Premium").length).toBe(
      SUBAGENT_MODEL_CATALOG.filter((entry) => entry.tier === "premium").length
    )
  })

  it("ticks exactly the workspace's stored set", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)

    renderSection()
    await waitForEditable()

    for (const entry of SUBAGENT_MODEL_CATALOG) {
      expect(screen.getByLabelText(new RegExp(entry.label))).toHaveAttribute(
        "data-state",
        DEFAULT_SUBAGENT_MODELS.includes(entry.id) ? "checked" : "unchecked"
      )
    }
  })

  it("adding a premium model saves the whole list with it appended", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: [...DEFAULT_SUBAGENT_MODELS, PREMIUM.id] } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    await waitForEditable()
    await user.click(screen.getByLabelText(new RegExp(PREMIUM.label)))

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: [...DEFAULT_SUBAGENT_MODELS, PREMIUM.id] })
    )
  })

  it("unticking a model saves the list without it", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: [DEFAULT_SUBAGENT_MODELS[1]] } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    await waitForEditable()
    const first = SUBAGENT_MODEL_CATALOG.find((entry) => entry.id === DEFAULT_SUBAGENT_MODELS[0])!
    await user.click(screen.getByLabelText(new RegExp(first.label)))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: [DEFAULT_SUBAGENT_MODELS[1]] }))
  })

  it("a non-admin sees the set but cannot change it", async () => {
    await seedSettings([], DEFAULT_SUBAGENT_MODELS)
    const update = vi.spyOn(workspaceSettingsApi, "update")
    const user = userEvent.setup()

    renderSection()
    const checkbox = screen.getByLabelText(new RegExp(PREMIUM.label))
    expect(checkbox).toBeDisabled()
    await user.click(checkbox)

    expect(update).not.toHaveBeenCalled()
  })

  it("round-trips an untick and retick to the canonical order, so the default elides again", async () => {
    // Stored in an order no admin would have arranged by hand — the shape a
    // naive append leaves behind, and the one that stops the default eliding.
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [DEFAULT_SUBAGENT_MODELS[1]])
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: DEFAULT_SUBAGENT_MODELS } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    await waitForEditable()
    const first = SUBAGENT_MODEL_CATALOG.find((entry) => entry.id === DEFAULT_SUBAGENT_MODELS[0])!
    await user.click(screen.getByLabelText(new RegExp(first.label)))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: DEFAULT_SUBAGENT_MODELS }))
  })

  it("falls back to the shipped default set while the bootstrap is unresolved, and claims nothing", () => {
    renderSection()

    for (const entry of SUBAGENT_MODEL_CATALOG) {
      const box = screen.getByLabelText(new RegExp(entry.label))
      expect(box).toHaveAttribute("data-state", DEFAULT_SUBAGENT_MODELS.includes(entry.id) ? "checked" : "unchecked")
      expect(box).toBeDisabled()
    }
    expect(screen.queryByText(/agents can.t delegate/)).toBeNull()
  })

  it("says so once an empty set is genuinely what the workspace stored", async () => {
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [])

    renderSection()

    expect(await screen.findByText(/agents can.t delegate/)).toBeInTheDocument()
  })

  it("keeps a stored model the catalog no longer lists tickable, so it can be dropped", async () => {
    const retired = "openrouter:anthropic/claude-sonnet-4.6"
    await seedSettings([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [...DEFAULT_SUBAGENT_MODELS, retired])
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: DEFAULT_SUBAGENT_MODELS } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection()
    await waitForEditable()
    await user.click(screen.getByLabelText(/Claude Sonnet 4.6/))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: DEFAULT_SUBAGENT_MODELS }))
  })
})
