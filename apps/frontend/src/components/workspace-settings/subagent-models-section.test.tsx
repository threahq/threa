import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  DEFAULT_SUBAGENT_MODELS,
  WORKSPACE_PERMISSION_SCOPES,
  type WorkspaceBootstrap,
  type WorkspacePermissionSlug,
  type WorkspaceSettings,
} from "@threahq/types"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceModelKeys } from "@/hooks/use-workspace-models"
import { workspaceSettingsApi } from "@/api"
import { createMockModel } from "@/test/fixtures"
import { SubagentModelsSection } from "./subagent-models-section"

const TERRA = createMockModel(DEFAULT_SUBAGENT_MODELS[0], "GPT-5.6 Terra", {
  lab: "openai",
  price: { inputPerMTok: 2, outputPerMTok: 12 },
})
const SONNET = createMockModel(DEFAULT_SUBAGENT_MODELS[1], "Claude Sonnet 5", { recommendedRank: 1 })
const PREMIUM = createMockModel("openrouter:anthropic/claude-opus-5.5", "Claude Opus 5.5", { tier: "premium" })
const LOCKED = createMockModel("openrouter:anthropic/claude-fable-5.2", "Claude Fable 5.2", {
  tier: "locked",
  access: "plan_locked",
})
const CATALOG = [TERRA, SONNET, PREMIUM, LOCKED]

function seedBootstrap(
  queryClient: QueryClient,
  viewerPermissions: WorkspacePermissionSlug[],
  subagentModels: string[],
  catalog = CATALOG
) {
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions)
  queryClient.setQueryData(workspacesModule.workspaceKeys.bootstrap("ws_1"), {
    workspaceSettings: { subagentModels, premiumModels: false } as WorkspaceSettings,
  } as unknown as WorkspaceBootstrap)
  queryClient.setQueryData(workspaceModelKeys.list("ws_1"), catalog)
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
    await user.click(screen.getByLabelText(PREMIUM.label))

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
    await user.click(screen.getByLabelText(TERRA.label))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { subagentModels: [DEFAULT_SUBAGENT_MODELS[1]] }))
  })

  it("round-trips an untick and retick to the canonical order, so the default elides again", async () => {
    const queryClient = new QueryClient()
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], [DEFAULT_SUBAGENT_MODELS[1]])
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ subagentModels: DEFAULT_SUBAGENT_MODELS } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient)
    await user.click(screen.getByLabelText(TERRA.label))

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

  it("lists the catalog in its groups, with prices and plan-locked models disabled", () => {
    const queryClient = new QueryClient()
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)

    renderSection(queryClient)

    const recommended = screen.getByRole("group", { name: /Recommended/ })
    expect(within(recommended).getByLabelText(SONNET.label)).toHaveAttribute("data-state", "checked")
    const more = screen.getByRole("group", { name: /More models/ })
    expect(within(more).getByLabelText(TERRA.label)).toHaveAccessibleDescription("$2 · $12")
    expect(screen.getByRole("group", { name: /Premium/ })).toBeInTheDocument()
    expect(
      within(screen.getByRole("group", { name: /Needs a higher plan/ })).getByLabelText(LOCKED.label)
    ).toBeDisabled()
  })

  it("turning on premium models saves the workspace setting", async () => {
    const queryClient = new QueryClient()
    seedBootstrap(queryClient, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN], DEFAULT_SUBAGENT_MODELS)
    const update = vi
      .spyOn(workspaceSettingsApi, "update")
      .mockResolvedValue({ premiumModels: true } as WorkspaceSettings)
    const user = userEvent.setup()

    renderSection(queryClient, { open: false })
    await user.click(screen.getByRole("switch", { name: /Premium models/ }))

    await waitFor(() => expect(update).toHaveBeenCalledWith("ws_1", { premiumModels: true }))
  })
})
