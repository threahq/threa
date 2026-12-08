import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  DEFAULT_SUBAGENT_MODELS,
  SUBAGENT_MODEL_CATALOG,
  WORKSPACE_PERMISSION_SCOPES,
  type WorkspaceBootstrap,
  type WorkspacePermissionSlug,
  type WorkspaceSettings,
} from "@threahq/types"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { workspaceSettingsApi } from "@/api"
import { SubagentModelsSection } from "./subagent-models-section"

const PREMIUM = SUBAGENT_MODEL_CATALOG.find((entry) => entry.tier === "premium")!

function seedBootstrap(
  queryClient: QueryClient,
  viewerPermissions: WorkspacePermissionSlug[],
  subagentModels: string[]
) {
  queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
    viewerPermissions,
    workspaceSettings: { subagentModels } as WorkspaceSettings,
  } as unknown as WorkspaceBootstrap)
}

function renderSection(queryClient: QueryClient, { open = true } = {}) {
  const result = render(
    <QueryClientProvider client={queryClient}>
      <SubagentModelsSection workspaceId="ws_1" />
    </QueryClientProvider>
  )
  if (open) fireEvent.click(screen.getByRole("button", { name: /Workspace subagent models/ }))
  return result
}

describe("SubagentModelsSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("adding a premium model saves the whole list with it appended", async () => {
    const queryClient = new QueryClient()
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: [...DEFAULT_SUBAGENT_MODELS, PREMIUM.id] } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient)
    await user.click(screen.getByLabelText(new RegExp(PREMIUM.label)))

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: [...DEFAULT_SUBAGENT_MODELS, PREMIUM.id] })
    )
  })

  it("unticking a model saves the list without it", async () => {
    const queryClient = new QueryClient()
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: [DEFAULT_SUBAGENT_MODELS[1]] } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient)
    const first = SUBAGENT_MODEL_CATALOG.find((entry) => entry.id === DEFAULT_SUBAGENT_MODELS[0])!
    await user.click(screen.getByLabelText(new RegExp(first.label)))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: [DEFAULT_SUBAGENT_MODELS[1]] }))
  })

  it("round-trips an untick and retick to the canonical order, so the default elides again", async () => {
    const queryClient = new QueryClient()
    // Stored in an order no admin would have arranged by hand — the shape a
    // naive append leaves behind, and the one that stops the default eliding.
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [DEFAULT_SUBAGENT_MODELS[1]])
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: DEFAULT_SUBAGENT_MODELS } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient)
    const first = SUBAGENT_MODEL_CATALOG.find((entry) => entry.id === DEFAULT_SUBAGENT_MODELS[0])!
    await user.click(screen.getByLabelText(new RegExp(first.label)))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: DEFAULT_SUBAGENT_MODELS }))
  })

  it("keeps a stored model the catalog no longer lists tickable, so it can be dropped", async () => {
    const queryClient = new QueryClient()
    const retired = "openrouter:anthropic/claude-sonnet-4.6"
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [...DEFAULT_SUBAGENT_MODELS, retired])
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: DEFAULT_SUBAGENT_MODELS } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient)
    await user.click(screen.getByLabelText(/Claude Sonnet 4.6/))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: DEFAULT_SUBAGENT_MODELS }))
  })
})
