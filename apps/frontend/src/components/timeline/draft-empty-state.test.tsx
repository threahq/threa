import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import type { AgentBot } from "@/hooks/use-active-bot-presence"
import * as draftAgent from "@/components/stream-settings/use-draft-agent-picker"
import * as pickers from "@/components/stream-settings/use-session-command-pickers"
import { DraftEmptyState } from "./draft-empty-state"

const agentBot = { bot: { id: "bot_1", name: "Test Agent" }, connected: true, canStart: true } as AgentBot
const persona = {
  id: "persona_1",
  slug: "ariadne",
  name: "Ariadne",
  avatarEmoji: null,
  avatarUrl: null,
  kind: "system",
}

type DraftAgent = ReturnType<typeof draftAgent.useDraftAgentPicker>

function setup(
  draft: Partial<Pick<DraftAgent, "isLoaded" | "agent" | "currentBot" | "model">>,
  thinking?: pickers.SessionCommandPicker
) {
  vi.spyOn(draftAgent, "useDraftAgentPicker").mockReturnValue({
    isLoaded: true,
    agent: { companionMode: "on", agentBotId: null },
    agentModel: null,
    model: undefined,
    currentBot: null,
    persona: { selectedPersonaId: persona.id, selectedPersona: persona, companionName: persona.name },
    personaPicker: { workspaceId: "ws_1", personas: [persona], selectedPersonaId: persona.id },
    onPick: vi.fn(),
    ...draft,
  } as DraftAgent)
  vi.spyOn(pickers, "useSessionCommandPickers").mockReturnValue({ thinking })
  render(<DraftEmptyState workspaceId="ws_1" draftId="draft_1" />)
}

const botDraft = { agent: { companionMode: "off" as const, agentBotId: "bot_1" }, currentBot: agentBot }
const models = {
  suggestions: [
    { value: "model-a", label: "Model A" },
    { value: "model-b", label: "Model B" },
  ],
  onPick: vi.fn(),
}
const levels = { suggestions: [{ value: "low" }, { value: "high" }], onPick: vi.fn() }

afterEach(() => {
  vi.restoreAllMocks()
})

describe("DraftEmptyState", () => {
  it("offers the bot, the model and the thinking level a new session starts on as pickers", () => {
    setup({ ...botDraft, model: { ...models, value: "model-a" } }, { ...levels, value: "high" })
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Test Agent")
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Model A")
    expect(screen.getByRole("combobox", { name: "Thinking" })).toHaveTextContent("high")
  })

  it("names a model and a thinking level the session has not settled on", () => {
    setup({ ...botDraft, model: { ...models, value: null } }, { ...levels, value: null })
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("automatic model")
    expect(screen.getByRole("combobox", { name: "Thinking" })).toHaveTextContent("automatic thinking")
  })

  it("offers only the agent when the bot's machine advertises no models or levels", () => {
    setup(botDraft)
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Test Agent")
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "Thinking" })).not.toBeInTheDocument()
  })

  it("says when the bot can't start, and still offers the picker", () => {
    setup({ ...botDraft, currentBot: { ...agentBot, connected: false, canStart: false } })
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Test Agent")
    expect(screen.getByText(/Test Agent can't start right now/)).toBeInTheDocument()
  })

  it("offers the persona that answers as the agent picker", () => {
    setup({})
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Ariadne")
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument()
  })

  it("keeps the default empty state while replies are quiet", () => {
    setup({ agent: { companionMode: "off", agentBotId: null } })
    expect(screen.getByText("Start a conversation")).toBeInTheDocument()
    expect(screen.getByText("Type a message below to begin this scratchpad.")).toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
  })

  it("shows nothing until the draft is read, so the quiet copy never flashes first", () => {
    setup({ isLoaded: false, agent: { companionMode: "off", agentBotId: null } })
    expect(screen.queryByText("Start a conversation")).not.toBeInTheDocument()
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
  })
})
