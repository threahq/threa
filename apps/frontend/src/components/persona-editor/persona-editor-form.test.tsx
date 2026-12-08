import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type {
  PersonaConfigResponse,
  PersonaResolvedConfig,
  WorkspaceBootstrap,
  WorkspaceSettings,
} from "@threahq/types"
import { personasApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { PersonaEditorForm } from "./persona-editor-form"

afterEach(() => vi.restoreAllMocks())

function defaults(): PersonaResolvedConfig {
  return {
    id: "persona_system_ariadne",
    workspaceId: null,
    slug: "ariadne",
    name: "Ariadne",
    description: "Your AI thinking companion.",
    avatarEmoji: ":thread:",
    avatarUrl: null,
    systemPrompt: "You are Ariadne.",
    model: "openrouter:anthropic/claude-sonnet-4.6",
    escalationModel: "openrouter:anthropic/claude-opus-4.8",
    temperature: 0.7,
    maxTokens: null,
    enabledTools: ["send_message", "web_search"],
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: null,
    brevityPrompt: null,
    managedBy: "system",
    status: "active",
    visibility: "visible",
    e2eCapable: true,
  }
}

function config(overrides: Partial<PersonaConfigResponse> = {}): PersonaConfigResponse {
  const d = defaults()
  return {
    kind: "builtin",
    defaults: d,
    overridePatch: null,
    overrideUpdatedAt: null,
    resolved: d,
    draft: null,
    attachments: [],
    availableModels: [
      { id: "openrouter:anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6", singleRegion: false },
      { id: "openrouter:anthropic/claude-opus-4.8", label: "Claude Opus 4.8", singleRegion: false },
    ],
    ...overrides,
  }
}

function renderForm(cfg: PersonaConfigResponse = config(), governedModels: string[] = []) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
    workspaceSettings: { subagentModels: governedModels } as WorkspaceSettings,
  } as unknown as WorkspaceBootstrap)
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <PersonaEditorForm workspaceId="ws_1" personaId="persona_system_ariadne" config={cfg} />
    </QueryClientProvider>
  )
  const rerenderWith = (next: PersonaConfigResponse) =>
    utils.rerender(
      <QueryClientProvider client={queryClient}>
        <PersonaEditorForm workspaceId="ws_1" personaId="persona_system_ariadne" config={next} />
      </QueryClientProvider>
    )
  return { ...utils, rerenderWith }
}

describe("PersonaEditorForm (restricted built-in editor)", () => {
  it("offers only the editable fields — no locked identity/prompt inputs; the prompt is read-only", async () => {
    const user = userEvent.setup()
    renderForm()

    // Editable fields present.
    expect(screen.getByText("Model")).toBeInTheDocument()
    expect(screen.getByText("Tone")).toBeInTheDocument()
    expect(screen.getByText("Brevity")).toBeInTheDocument()
    expect(screen.getByText("Tools")).toBeInTheDocument()

    // Locked identity/prompt inputs are absent.
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Persona system prompt editor")).not.toBeInTheDocument()

    // The system prompt is shown read-only inside a disclosure.
    await user.click(screen.getByRole("button", { name: /System prompt/ }))
    expect(await screen.findByText("You are Ariadne.")).toBeInTheDocument()
  })

  it("saves the escalation model as a sparse patch key", async () => {
    const put = vi
      .spyOn(personasApi, "putOverride")
      .mockResolvedValue({ persona: { id: "persona_system_ariadne" } as never, updatedAt: "2026-07-11T00:00:00Z" })
    const user = userEvent.setup()
    renderForm(config(), ["openrouter:anthropic/claude-sonnet-4.6"])

    await user.click(screen.getByRole("combobox", { name: /Escalation model/ }))
    await user.click(await screen.findByRole("option", { name: "Claude Sonnet 4.6" }))
    await user.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("ws_1", "persona_system_ariadne", {
        patch: { escalationModel: "openrouter:anthropic/claude-sonnet-4.6" },
        expectedUpdatedAt: null,
      })
    )
  })

  it("saves a sparse patch containing only editable keys", async () => {
    const put = vi
      .spyOn(personasApi, "putOverride")
      .mockResolvedValue({ persona: { id: "persona_system_ariadne" } as never, updatedAt: "2026-07-11T00:00:00Z" })
    const user = userEvent.setup()
    renderForm()

    // Toggle a tool off — the only thing that changed.
    await user.click(screen.getByRole("checkbox", { name: "Web search" }))
    await user.click(screen.getByRole("button", { name: "Save" }))

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("ws_1", "persona_system_ariadne", {
        patch: { enabledTools: ["send_message"] },
        expectedUpdatedAt: null,
      })
    )
  })

  it("adopts a concurrent override that arrives via broadcast when pristine (no silent clobber)", async () => {
    const put = vi
      .spyOn(personasApi, "putOverride")
      .mockResolvedValue({ persona: { id: "persona_system_ariadne" } as never, updatedAt: "2026-07-11T03:00:00Z" })
    const { rerenderWith } = renderForm()

    // Initially the model trigger shows the default.
    expect(screen.getByText("Claude Sonnet 4.6")).toBeInTheDocument()

    rerenderWith(
      config({
        overridePatch: { model: "openrouter:anthropic/claude-opus-4.8" },
        overrideUpdatedAt: "2026-07-11T02:00:00Z",
        resolved: { ...defaults(), model: "openrouter:anthropic/claude-opus-4.8" },
      })
    )

    // Pristine form adopts their model; Save stays disabled and never fires.
    await waitFor(() =>
      expect(within(screen.getByRole("combobox", { name: "Model" })).getByText("Claude Opus 4.8")).toBeInTheDocument()
    )
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled()
    expect(put).not.toHaveBeenCalled()
  })

  it("surfaces a conflict instead of clobbering when a concurrent override arrives mid-edit (INV-63)", async () => {
    const user = userEvent.setup()
    const { rerenderWith } = renderForm()

    await user.click(screen.getByRole("checkbox", { name: "Web search" }))

    rerenderWith(
      config({
        overridePatch: { model: "openrouter:anthropic/claude-opus-4.8" },
        overrideUpdatedAt: "2026-07-11T02:00:00Z",
        resolved: { ...defaults(), model: "openrouter:anthropic/claude-opus-4.8" },
      })
    )

    expect(await screen.findByText(/Someone else updated this persona/)).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "Web search" })).not.toBeChecked()
  })

  it("a pending debounce does not resurrect the draft after Save (ghost-draft regression)", async () => {
    const putDraft = vi.spyOn(personasApi, "putDraft").mockResolvedValue({
      patch: { enabledTools: ["send_message"] },
      testStreamId: null,
      updatedAt: "2026-07-11T00:00:00Z",
    })
    const putOverride = vi
      .spyOn(personasApi, "putOverride")
      .mockResolvedValue({ persona: { id: "persona_system_ariadne" }, updatedAt: "2026-07-11T00:00:01Z" } as never)
    const user = userEvent.setup()
    renderForm()

    await user.click(screen.getByRole("checkbox", { name: "Web search" }))
    await user.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(putOverride).toHaveBeenCalled())

    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(putDraft).not.toHaveBeenCalled()
  })
})
