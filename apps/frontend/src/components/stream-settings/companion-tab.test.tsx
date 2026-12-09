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

function persona(overrides: Partial<PersonaListItem> & Pick<PersonaListItem, "id" | "slug" | "name">): PersonaListItem {
  return {
    description: null,
    avatarEmoji: null,
    model: "openrouter:anthropic/claude-haiku-4.5",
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
  vi.spyOn(workspacesHooks, "useCurrentWorkspaceUser").mockReturnValue(null)
  vi.spyOn(streamsHooks, "useUpdateCompanionMode").mockReturnValue({
    mutateAsync: companionMutate,
    isPending: false,
  } as unknown as ReturnType<typeof streamsHooks.useUpdateCompanionMode>)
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

    // Defaults pin at CREATE; a legacy null pointer displays (and dispatches
    // as) the built-in default, never the currently-configured one.
    expect(screen.getByText(/Ariadne answers each new message/)).toBeInTheDocument()
  })

  it("should offer the companion mode toggle but no agent picker or brief section when the scratchpad is encrypted", async () => {
    renderTab({ e2eEnabled: true, companionMode: "on" })

    const group = screen.getByRole("radiogroup", { name: "Agent replies" })
    await userEvent.click(within(group).getByRole("radio", { name: "Quiet" }))

    expect({
      modeUpdates: companionMutate.mock.calls,
      agentPicker: screen.queryByRole("combobox", { name: "Agent" }),
      addBrief: screen.queryByRole("button", { name: "Add brief" }),
    }).toEqual({ modeUpdates: [[{ companionMode: "off" }]], agentPicker: null, addBrief: null })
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
        model: "openrouter:anthropic/claude-sonnet-5",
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
