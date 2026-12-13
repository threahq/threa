import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import type { AgentBot } from "@/hooks/use-active-bot-presence"
import * as botPresence from "@/hooks/use-active-bot-presence"
import * as pickers from "@/components/stream-settings/use-session-command-pickers"
import * as draftStore from "@/stores/draft-store"
import { DraftEmptyState } from "./draft-empty-state"

const draft = {
  id: "draft_1",
  workspaceId: "ws_1",
  displayName: null,
  companionMode: "on" as const,
  agentBotId: "bot_1",
  createdAt: 0,
}

const agentBot = { bot: { id: "bot_1", name: "Test Agent" }, connected: true } as AgentBot

function shown(value: string | null, suggestions: { value: string; label?: string }[] = []) {
  return { value, suggestions }
}

function setup(bot: AgentBot | null, values: pickers.SessionCommandValues) {
  vi.spyOn(draftStore, "useDraftScratchpadsFromStore").mockReturnValue([draft])
  vi.spyOn(botPresence, "useActiveBotPresence").mockReturnValue(bot)
  vi.spyOn(pickers, "useSessionCommandValues").mockReturnValue(values)
  render(<DraftEmptyState workspaceId="ws_1" draftId="draft_1" />)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("DraftEmptyState", () => {
  it("names the agent and shows the model label and thinking level a new session starts on", () => {
    setup(agentBot, {
      model: shown("model-a", [{ value: "model-a", label: "Model A" }]),
      thinking: shown("high"),
    })
    expect(screen.getByText("Talk to Test Agent")).toBeInTheDocument()
    expect(screen.getByText("Model A · high")).toBeInTheDocument()
  })

  it("shows the title alone when no start values are known", () => {
    setup(agentBot, { model: shown(null), thinking: shown(null) })
    expect(screen.getByText("Talk to Test Agent")).toBeInTheDocument()
    expect(screen.queryByText(/·/)).not.toBeInTheDocument()
    expect(screen.queryByText("Type a message below to begin this scratchpad.")).not.toBeInTheDocument()
  })

  it("shows only the model when the thinking level is unknown, falling back to its value", () => {
    setup(agentBot, { model: shown("model-b"), thinking: shown(null) })
    expect(screen.getByText("model-b")).toBeInTheDocument()
  })

  it("keeps the default empty state without an agent bot", () => {
    setup(null, {})
    expect(screen.getByText("Start a conversation")).toBeInTheDocument()
    expect(screen.getByText("Type a message below to begin this scratchpad.")).toBeInTheDocument()
  })
})
