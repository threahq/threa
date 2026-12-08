import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import {
  DEFAULT_SUBAGENT_MODELS,
  SUBAGENT_MODEL_CATALOG,
  type WorkspaceBootstrap,
  type WorkspaceSettings,
} from "@threahq/types"
import * as contextsModule from "@/contexts"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { PersonalSubagentModelsSection } from "./subagent-models-settings"

const TERRA = "openrouter:openai/gpt-5.6-terra"
const SONNET = "openrouter:anthropic/claude-sonnet-5"
const OPUS = "openrouter:anthropic/claude-opus-5"

const updatePreference = vi.fn().mockResolvedValue(undefined)

function mockPreferences(subagentModels: string[]) {
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { subagentModels },
    updatePreference,
    isLoading: false,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
}

function renderSection(workspaceModels: string[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
    workspaceSettings: { subagentModels: workspaceModels } as WorkspaceSettings,
  } as unknown as WorkspaceBootstrap)
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  const view = render(<PersonalSubagentModelsSection workspaceId="ws_1" />, { wrapper: Wrapper })
  openModels()
  return view
}

/** The models sit behind a disclosure whose trigger carries the current summary. */
function openModels() {
  const trigger = screen.queryByRole("button", { name: /Your subagent models/ })
  if (trigger) fireEvent.click(trigger)
}

describe("PersonalSubagentModelsSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updatePreference.mockClear()
  })

  it("unticking one stores the rest as the personal subset", async () => {
    mockPreferences([])
    const user = userEvent.setup()
    renderSection([TERRA, SONNET])

    await user.click(screen.getByLabelText("GPT-5.6 Terra"))

    await waitFor(() => expect(updatePreference).toHaveBeenCalledWith("subagentModels", [SONNET]))
  })

  it("ticking the last missing model back stores an empty list, so a widened workspace set still reaches the user", async () => {
    mockPreferences([SONNET])
    const user = userEvent.setup()
    renderSection([TERRA, SONNET])

    await user.click(screen.getByLabelText("GPT-5.6 Terra"))

    await waitFor(() => expect(updatePreference).toHaveBeenCalledWith("subagentModels", []))
  })

  it("keeps the last ticked model on, since an empty list would mean every model", async () => {
    mockPreferences([SONNET])
    const user = userEvent.setup()
    renderSection([TERRA, SONNET])

    const last = screen.getByLabelText("Claude Sonnet 5")
    expect(last).toBeDisabled()
    expect(last).toHaveAccessibleDescription(/Keep at least one model\./)
    await user.click(last)
    expect(updatePreference).not.toHaveBeenCalled()
  })

  it("says delegation is off when the stored subset no longer names a workspace model", () => {
    mockPreferences([OPUS])
    renderSection([TERRA, SONNET])

    // Ticks come from the STORED preference, so nothing is ticked — the picker
    // must not claim the full set the user does not actually have.
    expect(screen.getByLabelText("GPT-5.6 Terra")).toHaveAttribute("data-state", "unchecked")
    expect(screen.getByLabelText("Claude Sonnet 5")).toHaveAttribute("data-state", "unchecked")
    expect(screen.getByText(/nothing can be delegated for you/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Your subagent models/ })).toHaveTextContent("None picked")
  })

  it("falls back to the shipped default set and stays read-only while the bootstrap is unresolved", () => {
    mockPreferences([])
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    }
    render(<PersonalSubagentModelsSection workspaceId="ws_1" />, { wrapper: Wrapper })
    openModels()

    for (const modelId of DEFAULT_SUBAGENT_MODELS) {
      const box = screen.getByLabelText(SUBAGENT_MODEL_CATALOG.find((entry) => entry.id === modelId)!.label)
      expect(box).toHaveAttribute("data-state", "checked")
      expect(box).toBeDisabled()
    }
  })
})
