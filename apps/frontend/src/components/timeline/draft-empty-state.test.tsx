import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import type { BotSessionStarter } from "@threahq/types"
import type { AgentBot } from "@/hooks/use-active-bot-presence"
import * as starters from "@/hooks/use-session-starters"
import * as draftAgent from "@/components/stream-settings/use-draft-agent-picker"
import * as pickers from "@/components/stream-settings/use-session-command-pickers"
import { DraftEmptyState } from "./draft-empty-state"

const agentBot = { bot: { id: "bot_1", name: "Test Agent" }, connected: true } as AgentBot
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
  draft: Partial<Pick<DraftAgent, "agent" | "agentModel" | "currentBot">>,
  session: { starter?: Partial<BotSessionStarter>; thinking?: pickers.SessionCommandPicker } = {}
) {
  vi.spyOn(draftAgent, "useDraftAgentPicker").mockReturnValue({
    agent: { companionMode: "on", agentBotId: null },
    agentModel: null,
    currentBot: null,
    persona: { selectedPersonaId: persona.id, selectedPersona: persona, companionName: persona.name },
    personaPicker: { workspaceId: "ws_1", personas: [persona], selectedPersonaId: persona.id },
    onPick: vi.fn(),
    pickModel: vi.fn(),
    ...draft,
  } as DraftAgent)
  vi.spyOn(starters, "useFreshStarter").mockReturnValue(session.starter as BotSessionStarter | undefined)
  vi.spyOn(pickers, "useSessionCommandPickers").mockReturnValue({ thinking: session.thinking })
  render(<DraftEmptyState workspaceId="ws_1" draftId="draft_1" />)
}

const botDraft = { agent: { companionMode: "off" as const, agentBotId: "bot_1" }, currentBot: agentBot }
const models = [
  { value: "model-a", label: "Model A" },
  { value: "model-b", label: "Model B" },
]
const levels = { suggestions: [{ value: "low" }, { value: "high" }], onPick: vi.fn() }

afterEach(() => {
  vi.restoreAllMocks()
})

describe("DraftEmptyState", () => {
  it("offers the bot, the model and the thinking level a new session starts on as pickers", () => {
    setup(botDraft, {
      starter: { modelSuggestions: models, startModel: "model-a" },
      thinking: { ...levels, value: "high" },
    })
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Test Agent")
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Model A")
    expect(screen.getByRole("combobox", { name: "Thinking" })).toHaveTextContent("high")
  })

  it("shows the model picked for the draft over the starter's, and names an unknown thinking level", () => {
    setup(
      { ...botDraft, agentModel: "model-b" },
      { starter: { modelSuggestions: models, startModel: "model-a" }, thinking: { ...levels, value: null } }
    )
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Model B")
    expect(screen.getByRole("combobox", { name: "Thinking" })).toHaveTextContent("default thinking")
  })

  it("offers only the agent when the bot's machine advertises no models or levels", () => {
    setup(botDraft)
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Test Agent")
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument()
    expect(screen.queryByRole("combobox", { name: "Thinking" })).not.toBeInTheDocument()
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
})
