import { QueryClientProvider, QueryClient } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import { type PersonaListItem, type Stream, type WorkspaceBootstrap } from "@threahq/types"
import * as workspacesHooks from "@/hooks/use-workspaces"
import * as streamsHooks from "@/hooks/use-streams"
import * as rosterHooks from "@/hooks/use-companion-roster"
import * as defaultCompanionHooks from "@/hooks/use-default-companion-persona"
import * as emojiHooks from "@/hooks/use-workspace-emoji"
import * as botPresenceHooks from "@/hooks/use-active-bot-presence"
import * as briefHooks from "@/hooks/use-stream-brief"
import * as workspaceStore from "@/stores/workspace-store"
import { MemoryRouter } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import { CompanionTab } from "./companion-tab"

const companionMutate = vi.fn(async () => ({}) as Stream)
const agentMutate = vi.fn(async () => ({}) as Stream)

function persona(overrides: Partial<PersonaListItem> & Pick<PersonaListItem, "id" | "slug" | "name">): PersonaListItem {
  return {
    description: null,
    avatarEmoji: null,
    model: "anthropic/claude-haiku-4.5",
    kind: "custom",
    ownerUserId: null,
    avatarUrl: null,
    isCustomized: false,
    status: "active",
    ...overrides,
  }
}

const ARIADNE = persona({ id: "persona_ariadne", slug: "ariadne", name: "Ariadne", kind: "builtin" })
const COACH = persona({ id: "persona_coach", slug: "coach", name: "Coach", avatarEmoji: "🏋️" })

beforeEach(() => {
  companionMutate.mockClear()
  agentMutate.mockClear()
  vi.spyOn(workspacesHooks, "useCurrentWorkspaceUser").mockReturnValue(null)
  vi.spyOn(streamsHooks, "useUpdateCompanionMode").mockReturnValue({
    mutateAsync: companionMutate,
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useUpdateCompanionMode>)
  vi.spyOn(streamsHooks, "useSetScratchpadAgent").mockReturnValue({
    mutateAsync: agentMutate,
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useSetScratchpadAgent>)
  vi.spyOn(botPresenceHooks, "useEligibleAgentBots").mockReturnValue([])
  vi.spyOn(botPresenceHooks, "useDefaultAgentBot").mockReturnValue(null)
  vi.spyOn(rosterHooks, "useCompanionRoster").mockReturnValue([ARIADNE, COACH])
  vi.spyOn(defaultCompanionHooks, "useDefaultCompanionPersona").mockReturnValue({
    effectiveDefault: ARIADNE,
    workspaceDefault: ARIADNE,
    personalDefault: undefined,
  } as unknown as ReturnType<typeof defaultCompanionHooks.useDefaultCompanionPersona>)
  vi.spyOn(emojiHooks, "useWorkspaceEmoji").mockReturnValue({
    toEmoji: (shortcode: string) => shortcode,
  } as unknown as ReturnType<typeof emojiHooks.useWorkspaceEmoji>)
  vi.spyOn(botPresenceHooks, "useActiveBotPresence").mockReturnValue(null)
  vi.spyOn(briefHooks, "useStreamBrief").mockReturnValue({
    data: undefined,
    isLoading: false,
  } as unknown as ReturnType<typeof briefHooks.useStreamBrief>)
  vi.spyOn(briefHooks, "useUpdateStreamBrief").mockReturnValue({
    mutateAsync: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof briefHooks.useUpdateStreamBrief>)
})

function streamFixture(overrides: Partial<Stream> = {}): Stream {
  return {
    id: "stream_sp",
    type: "scratchpad",
    companionMode: "on",
    companionPersonaId: null,
    e2eEnabled: false,
    ...overrides,
  } as unknown as Stream
}

function renderTab(overrides: Partial<Stream> = {}, rootStream?: Stream) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, createElement(TooltipProvider, null, children))
  }
  return render(
    <CompanionTab
      workspaceId="ws_1"
      stream={streamFixture(overrides)}
      allowedToolCategories={null}
      canManageToolPolicy={false}
      rootStream={rootStream}
    />,
    { wrapper: Wrapper }
  )
}

describe("CompanionTab persona picker", () => {
  it("sends companionPersonaId (keeping the current mode) when a different agent is picked", async () => {
    renderTab({ companionMode: "on", companionPersonaId: null })

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))
    await userEvent.click(await screen.findByRole("option", { name: /Coach/i }))

    expect(companionMutate).toHaveBeenCalledWith({ companionMode: "on", companionPersonaId: "persona_coach" })
  })

  it("turns agent replies off from the radio group", async () => {
    renderTab({ companionMode: "on" })

    const group = screen.getByRole("radiogroup", { name: "Agent replies" })
    await userEvent.click(within(group).getByRole("radio", { name: "Quiet" }))

    expect(companionMutate).toHaveBeenCalledWith({ companionMode: "off" })
  })

  it("does NOT retroactively apply a changed default to a stream with a null pointer", () => {
    vi.spyOn(defaultCompanionHooks, "useDefaultCompanionPersona").mockReturnValue({
      effectiveDefault: COACH,
      workspaceDefault: COACH,
      personalDefault: undefined,
    })
    renderTab({ companionPersonaId: null })

    expect(screen.getByText(/Ariadne answers each new message/)).toBeInTheDocument()
  })

  it("should offer Ariadne and the owner's bots but no brief section when the scratchpad is encrypted", async () => {
    vi.spyOn(workspacesHooks, "useCurrentWorkspaceUser").mockReturnValue({ id: "user_owner" } as unknown as ReturnType<
      typeof workspacesHooks.useCurrentWorkspaceUser
    >)
    vi.spyOn(botPresenceHooks, "useEligibleAgentBots").mockReturnValue([
      { bot: { id: "bot_mine", name: "Pi Box", avatarEmoji: null, avatarUrl: null }, connected: true, canStart: true },
    ] as unknown as botPresenceHooks.AgentBot[])
    renderTab({ e2eEnabled: true, companionMode: "on", createdBy: "user_owner" })

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))
    const offered = (await screen.findAllByRole("option")).map((option) => option.textContent)
    await userEvent.click(screen.getByRole("option", { name: /^Pi Box\s*connected$/ }))

    expect({
      offered,
      agent: agentMutate.mock.calls,
      addBrief: screen.queryByRole("button", { name: "Add brief" }),
    }).toEqual({
      offered: [expect.stringContaining("Ariadne"), expect.stringMatching(/^Pi Box\s*connected$/)],
      agent: [[{ botId: "bot_mine" }]],
      addBrief: null,
    })
  })
})

describe("CompanionTab while a bot answers", () => {
  const PI_BOX = {
    bot: { id: "bot_mine", name: "Pi Box", avatarEmoji: null, avatarUrl: null },
    connected: true,
    canStart: true,
  } as unknown as botPresenceHooks.AgentBot

  function asViewer(id: string) {
    vi.spyOn(workspacesHooks, "useCurrentWorkspaceUser").mockReturnValue({ id } as unknown as ReturnType<
      typeof workspacesHooks.useCurrentWorkspaceUser
    >)
  }

  function renderWithBot(overrides: Partial<Stream> = {}) {
    vi.spyOn(botPresenceHooks, "useEligibleAgentBots").mockReturnValue([PI_BOX])
    vi.spyOn(botPresenceHooks, "useActiveBotPresence").mockReturnValue(PI_BOX)
    return renderTab({ createdBy: "user_owner", agentBotId: "bot_mine", companionMode: "off", ...overrides })
  }

  it("should read On with the bot named while a bot answers", () => {
    asViewer("user_owner")
    renderWithBot()

    expect({
      on: screen.getByRole("radio", { name: "On" }).getAttribute("aria-checked"),
      answers: screen.queryByText("Pi Box answers each new message in this scratchpad.") !== null,
      agent: screen.getByRole("combobox", { name: "Agent" }).textContent,
    }).toEqual({ on: "true", answers: true, agent: expect.stringMatching(/^Pi Box\s*connected$/) })
  })

  it("should turn the companion on with the picked persona in one companion call", async () => {
    asViewer("user_owner")
    renderWithBot()

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))
    await userEvent.click(await screen.findByRole("option", { name: /Coach/i }))

    expect({ companion: companionMutate.mock.calls, agent: agentMutate.mock.calls }).toEqual({
      companion: [[{ companionMode: "on", companionPersonaId: "persona_coach" }]],
      agent: [],
    })
  })

  it("should clear the bot with one agent call when Quiet is picked", async () => {
    asViewer("user_owner")
    renderWithBot()

    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "Agent replies" })).getByRole("radio", { name: "Quiet" })
    )

    expect({ companion: companionMutate.mock.calls, agent: agentMutate.mock.calls }).toEqual({
      companion: [],
      agent: [[{ botId: null }]],
    })
  })

  it("should make the bot the agent with one agent call when the owner picks it", async () => {
    asViewer("user_owner")
    vi.spyOn(botPresenceHooks, "useEligibleAgentBots").mockReturnValue([PI_BOX])
    renderTab({ createdBy: "user_owner", companionMode: "on" })

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))
    await userEvent.click(await screen.findByRole("option", { name: /^Pi Box\s*connected$/ }))

    expect({ companion: companionMutate.mock.calls, agent: agentMutate.mock.calls }).toEqual({
      companion: [],
      agent: [[{ botId: "bot_mine" }]],
    })
  })

  it("should lock the agent controls for a member who is not the owner", () => {
    asViewer("user_member")
    renderWithBot()

    expect({
      modeOptions: screen.getAllByRole("radio").map((option) => (option as HTMLButtonElement).disabled),
      agentPicker: (screen.getByRole("combobox", { name: "Agent" }) as HTMLButtonElement).disabled,
    }).toEqual({ modeOptions: [true, true], agentPicker: true })
  })

  it("should offer a member who is not the owner none of their bots", async () => {
    asViewer("user_member")
    vi.spyOn(botPresenceHooks, "useEligibleAgentBots").mockReturnValue([PI_BOX])
    renderTab({ createdBy: "user_owner", companionMode: "on" })

    await userEvent.click(screen.getByRole("combobox", { name: "Agent" }))

    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      expect.stringContaining("Ariadne"),
      expect.stringContaining("Coach"),
    ])
  })

  it("should show the scratchpad's bot, read-only, in one of its threads", () => {
    asViewer("user_owner")
    const presence = vi.spyOn(botPresenceHooks, "useActiveBotPresence").mockReturnValue(PI_BOX)
    renderTab({ id: "stream_thread", type: "thread", rootStreamId: "stream_sp", companionMode: "on" }, {
      id: "stream_sp",
      type: "scratchpad",
      companionMode: "off",
      agentBotId: "bot_mine",
      createdBy: "user_owner",
    } as Stream)

    expect({
      presenceOf: presence.mock.lastCall,
      modeOptions: screen
        .getAllByRole("radio")
        .map((option) => [option.getAttribute("aria-checked"), (option as HTMLButtonElement).disabled]),
      agent: screen.getByRole("combobox", { name: "Agent" }).textContent,
      agentPicker: (screen.getByRole("combobox", { name: "Agent" }) as HTMLButtonElement).disabled,
      why: screen
        .getByRole("combobox", { name: "Agent" })
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent?.trim()),
    }).toEqual({
      why: ["Set by this thread's scratchpad."],
      presenceOf: ["ws_1", "stream_sp", "bot_mine"],
      modeOptions: [
        ["true", true],
        ["false", true],
      ],
      agent: expect.stringMatching(/^Pi Box\s*connected$/),
      agentPicker: true,
    })
  })

  it("should name the default bot as the default for new scratchpads", () => {
    vi.spyOn(botPresenceHooks, "useDefaultAgentBot").mockReturnValue(PI_BOX)
    renderTab({ companionMode: "on" })

    expect(screen.getByText(/Your default for new scratchpads: Pi Box\./)).toBeInTheDocument()
  })
})

describe("CompanionTab channel settings for a guest", () => {
  function viewerWith(viewerPermissions: WorkspaceBootstrap["viewerPermissions"]) {
    vi.spyOn(workspacesHooks, "useViewerPermissions").mockReturnValue(viewerPermissions)
  }

  function disabledControls() {
    return {
      modeOptions: screen.getAllByRole("radio").map((option) => (option as HTMLButtonElement).disabled),
      agentPicker: (screen.getByRole("combobox", { name: "Agent" }) as HTMLButtonElement).disabled,
      addBrief: (screen.getByRole("button", { name: "Add brief" }) as HTMLButtonElement).disabled,
    }
  }

  it("should disable the companion mode, agent and brief controls on a channel when the viewer lacks browse", () => {
    viewerWith([])
    renderTab({ type: "channel" })

    expect(disabledControls()).toEqual({ modeOptions: [true, true], agentPicker: true, addBrief: true })
  })

  it("should lock only the shared brief on a thread in a channel when the viewer lacks browse", () => {
    viewerWith([])
    renderTab({ id: "stream_thread", type: "thread", rootStreamId: "stream_chan" }, {
      id: "stream_chan",
      type: "channel",
    } as Stream)

    expect(disabledControls()).toEqual({ modeOptions: [false, false], agentPicker: false, addBrief: true })
  })

  it("should lock the shared brief on a thread whose root is not cached yet when the viewer lacks browse", () => {
    viewerWith([])
    renderTab({ id: "stream_thread", type: "thread", rootStreamId: "stream_chan" })

    expect(disabledControls()).toEqual({ modeOptions: [false, false], agentPicker: false, addBrief: true })
  })
})

describe("CompanionTab links to the account settings behind it", () => {
  function renderInWorkspace(overrides: Partial<Stream> = {}, rootStream?: Stream) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={["/w/ws_1/s/stream_sp"]}>
            <SettingsProvider>
              <CompanionTab
                workspaceId="ws_1"
                stream={streamFixture(overrides)}
                allowedToolCategories={null}
                canManageToolPolicy={false}
                rootStream={rootStream}
              />
            </SettingsProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    )
  }

  it("lets a member read a shared agent's instructions without editing them", async () => {
    vi.spyOn(workspaceStore, "useWorkspacePersonas").mockReturnValue([
      {
        id: "persona_ariadne",
        name: "Ariadne",
        model: "anthropic/claude-sonnet-5",
        systemPrompt: "You are Ariadne.\n\nCite your sources.",
        managedBy: "system",
      },
    ] as unknown as ReturnType<typeof workspaceStore.useWorkspacePersonas>)
    renderInWorkspace({ type: "channel" })

    const toggle = screen.getByRole("button", { name: /Agent instructions/ })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    await userEvent.click(toggle)

    expect(toggle).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("Cite your sources.")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Edit agent" })).not.toBeInTheDocument()
  })
})
