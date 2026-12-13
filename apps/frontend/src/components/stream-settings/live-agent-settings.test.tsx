import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { ToolPrivacyCategory, ToolPrivacyPolicy } from "@threahq/types"
import { streamKeys } from "@/hooks"
import * as streamsHooks from "@/hooks/use-streams"
import * as rosterHooks from "@/hooks/use-companion-roster"
import * as agentBotHooks from "@/hooks/use-active-bot-presence"
import * as emojiHooks from "@/hooks/use-workspace-emoji"
import * as workspacesHooks from "@/hooks/use-workspaces"
import * as workspaceStore from "@/stores/workspace-store"
import { MemoryRouter } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import * as briefHooks from "@/hooks/use-stream-brief"
import { LiveAgentSettings } from "./live-agent-settings"

type WorkspaceBot = ReturnType<typeof workspaceStore.useWorkspaceBots>[number]

const companionMutate = vi.fn(async () => {})
const toolMutate = vi.fn(async () => {})

beforeEach(() => {
  companionMutate.mockClear()
  toolMutate.mockClear()
  vi.spyOn(streamsHooks, "useUpdateCompanionMode").mockReturnValue({
    mutateAsync: companionMutate,
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useUpdateCompanionMode>)
  vi.spyOn(streamsHooks, "useSetScratchpadAgent").mockReturnValue({
    mutateAsync: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useSetScratchpadAgent>)
  vi.spyOn(agentBotHooks, "useEligibleAgentBots").mockReturnValue([])
  vi.spyOn(streamsHooks, "useUpdateToolPolicy").mockReturnValue({
    mutateAsync: toolMutate,
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useUpdateToolPolicy>)
  vi.spyOn(workspacesHooks, "useCurrentWorkspaceUser").mockReturnValue({
    id: "user_owner",
  } as unknown as ReturnType<typeof workspacesHooks.useCurrentWorkspaceUser>)
  vi.spyOn(workspaceStore, "useWorkspaceBots").mockReturnValue([])
  vi.spyOn(rosterHooks, "useCompanionRoster").mockReturnValue([])
  vi.spyOn(briefHooks, "useStreamBrief").mockReturnValue({
    data: null,
    isLoading: false,
  } as unknown as ReturnType<typeof briefHooks.useStreamBrief>)
  vi.spyOn(emojiHooks, "useWorkspaceEmoji").mockReturnValue({
    toEmoji: (shortcode: string) => shortcode,
  } as unknown as ReturnType<typeof emojiHooks.useWorkspaceEmoji>)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const ROSTER = [
  {
    id: "persona_ariadne",
    slug: "ariadne",
    name: "Ariadne",
    description: null,
    avatarEmoji: null,
    model: "openrouter:anthropic/claude-sonnet-5",
    kind: "builtin",
    avatarUrl: null,
    isCustomized: false,
  },
  {
    id: "persona_coach",
    slug: "coach",
    name: "Coach",
    description: null,
    avatarEmoji: "🏋️",
    model: "openrouter:anthropic/claude-haiku-4.5",
    kind: "custom",
    avatarUrl: null,
    isCustomized: false,
  },
]

function seedAndRender(opts: {
  createdBy?: string
  allowed?: ToolPrivacyPolicy
  configured?: ToolPrivacyCategory[]
  e2e?: boolean
  botMemberIds?: string[]
  botRuntimePresence?: Record<string, { status: string } | null>
  bots?: WorkspaceBot[]
  personas?: typeof ROSTER
  companionPersonaId?: string | null
  inWorkspace?: boolean
}) {
  if (opts.bots) {
    vi.spyOn(workspaceStore, "useWorkspaceBots").mockReturnValue(opts.bots)
  }
  if (opts.personas) {
    vi.spyOn(rosterHooks, "useCompanionRoster").mockReturnValue(
      opts.personas as unknown as ReturnType<typeof rosterHooks.useCompanionRoster>
    )
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_sp"), {
    stream: { createdBy: opts.createdBy ?? "user_owner", companionPersonaId: opts.companionPersonaId ?? null },
    allowedToolCategories: opts.allowed ?? null,
    configuredToolCategories: opts.configured,
    botMemberIds: opts.botMemberIds,
    botRuntimePresence: opts.botRuntimePresence,
  })
  function Wrapper({ children }: { children: ReactNode }) {
    const inner = createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TooltipProvider, null, children)
    )
    return opts.inWorkspace
      ? createElement(
          MemoryRouter,
          { initialEntries: ["/w/ws_1/s/stream_sp"] },
          createElement(SettingsProvider, null, inner)
        )
      : inner
  }
  return render(
    <LiveAgentSettings
      workspaceId="ws_1"
      streamId="stream_sp"
      companionMode="on"
      agentBotId={null}
      e2e={opts.e2e ?? false}
      sessionCommands={{}}
    />,
    { wrapper: Wrapper }
  )
}

describe("LiveAgentSettings", () => {
  it("changes companion mode via the live mutation", async () => {
    seedAndRender({})

    await userEvent.click(screen.getByRole("radio", { name: /quiet/i }))

    expect(companionMutate).toHaveBeenCalledWith({ companionMode: "off" })
  })

  it("lets the owner restrict tools via the live mutation", async () => {
    seedAndRender({ allowed: null, configured: ["web", "workspace"] })

    await userEvent.click(screen.getByRole("switch", { name: /restrict tool access/i }))

    expect(toolMutate).toHaveBeenCalledWith([])
  })

  it("hides the tool section from a non-owner but still shows companion mode", () => {
    seedAndRender({ createdBy: "someone_else" })

    expect(screen.queryByRole("switch", { name: /restrict tool access/i })).not.toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "On" })).toBeInTheDocument()
  })

  it("offers the companion-agent picker and sends companionPersonaId keeping the current mode", async () => {
    seedAndRender({ personas: ROSTER, companionPersonaId: null })

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))
    await userEvent.click(screen.getByRole("option", { name: /coach/i }))

    expect(companionMutate).toHaveBeenCalledWith({ companionMode: "on", companionPersonaId: "persona_coach" })
  })
})
