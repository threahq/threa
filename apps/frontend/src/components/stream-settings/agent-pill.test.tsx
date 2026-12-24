import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { base64ToBytes, buildWrapAad, bytesToBase64, unwrapStreamKey } from "@threahq/crypto"
import {
  SUPERVISOR_HELD_PRESENCE_TTL_MS,
  type BotRuntimePresenceSummary,
  type BotSessionStarter,
  type CommandArgumentSuggestion,
  type CommandInfo,
  type E2eKeyRollInput,
  type SetScratchpadAgentResponse,
  type Stream,
} from "@threahq/types"
import { e2eActorsApi } from "@/api/e2e-actors"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"
import { generateUIK, type UserIdentityKey } from "@/lib/crypto/keys"
import * as e2eSession from "@/stores/e2e-session-store"
import { AuthContext } from "@/auth/context"
import { ServicesProvider, type StreamService } from "@/contexts"
import { PendingMessagesProvider } from "@/contexts/pending-messages-context"
import * as preferencesModule from "@/contexts/preferences-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { streamKeys } from "@/hooks/use-streams"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { useStreamOrDraft } from "@/hooks/use-stream-or-draft"
import * as briefHooks from "@/hooks/use-stream-brief"
import * as emojiHooks from "@/hooks/use-workspace-emoji"
import { SyncEngineContext } from "@/sync/sync-engine"
import { promoteDraft, type DraftPromotionRequest } from "@/sync/draft-promotion"
import {
  botsTable,
  clearStreams,
  clearWorkspaceActorTables,
  draftScratchpadsTable,
  eventsTable,
  makeAgentBot,
  pendingOperationsTable,
  makeCachedStream,
  personasTable,
  seedWorkspaceUser,
  streamsTable,
  workspaceMetadataTable,
  type CachedBot,
  type CachedPersona,
} from "@/test/workspace-rows"
import { ScratchpadAgentPill } from "./agent-pill"

const WS = "ws_1"
const ME = "member_1"
const LIVE = "stream_sp"
const DRAFT = "draft_sp"

function bot(id: string, name: string, overrides: Partial<CachedBot> = {}): CachedBot {
  return makeAgentBot(WS, id, { ownerUserId: ME, name, ...overrides })
}

function persona(id: string, slug: string, name: string): CachedPersona {
  return {
    id,
    workspaceId: WS,
    slug,
    name,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    systemPrompt: null,
    model: "anthropic/claude-sonnet-5",
    temperature: null,
    maxTokens: null,
    enabledTools: null,
    managedBy: slug === "ariadne" ? "system" : "workspace",
    ownerUserId: null,
    status: "active",
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
  } as CachedPersona
}

const BOTS = [
  bot("bot_mine", "Pi Box"),
  bot("bot_shared", "Shared Box", { type: "shared", ownerUserId: null }),
  bot("bot_theirs", "Their Box", { ownerUserId: "member_2" }),
  bot("bot_archived", "Old Box", { archivedAt: "2026-03-02T10:00:00Z" }),
  bot("bot_plain", "Plain Box", { traits: [] }),
]

function liveStream(overrides: Partial<Stream> = {}): Stream {
  return {
    ...makeCachedStream(WS, LIVE, { type: "scratchpad", companionMode: "on", createdBy: ME, agentBotId: null }),
    ...overrides,
  } as unknown as Stream
}

interface Setup {
  stream?: Partial<Stream>
  botMemberIds?: string[]
  botRuntimePresence?: Record<string, Partial<BotRuntimePresenceSummary>>
  commands?: CommandInfo[]
  sessionStarters?: Array<
    { botId: string; lastSeenAt: string } & Partial<
      Pick<BotSessionStarter, "modelSuggestions" | "commands" | "startModel" | "startThinkingLevel">
    >
  >
  sessionOnlyBotIds?: string[]
  workspaceBootstrapPending?: boolean
  draft?: { companionMode?: "on" | "off"; agentBotId?: string; agentModel?: string }
}

async function setup(streamId: string, opts: Setup = {}) {
  await seedWorkspaceUser(WS, ME, "Kris")
  await botsTable().bulkPut(BOTS)
  await personasTable().bulkPut([
    persona("persona_ariadne", "ariadne", "Ariadne"),
    persona("persona_coach", "coach", "Coach"),
  ])
  const stream = liveStream(opts.stream)
  if (streamId === LIVE) await streamsTable().put({ ...stream, _cachedAt: 1 } as never)
  else
    await draftScratchpadsTable().put({
      id: streamId,
      workspaceId: WS,
      displayName: null,
      companionMode: "on",
      createdAt: 1,
      ...opts.draft,
    })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await workspaceMetadataTable().put({
    id: WS,
    workspaceId: WS,
    emojis: [],
    emojiWeights: {},
    commands: [],
    sessionStarters: (opts.sessionStarters ?? []).map((starter) => ({
      runtimeKind: "t3code" as const,
      modelSuggestions: [],
      commands: [],
      startModel: null,
      startThinkingLevel: null,
      ...starter,
    })),
    sessionOnlyBotIds: opts.sessionOnlyBotIds,
    _cachedAt: 1,
  })
  if (!opts.workspaceBootstrapPending) queryClient.setQueryData(workspaceKeys.bootstrap(WS), { streams: [] })
  queryClient.setQueryData(streamKeys.bootstrap(WS, LIVE), {
    stream,
    events: [],
    members: [],
    botMemberIds: opts.botMemberIds ?? [],
    botRuntimePresence: opts.botRuntimePresence,
    commands: opts.commands ?? [],
    membership: null,
    latestSequence: "0",
  })

  const answer = (changes: Partial<Stream>) => async () => liveStream({ ...opts.stream, ...changes })
  const streams = {
    setAgent: vi.fn(
      async (_ws: string, _id: string, { botId }: { botId: string | null }): Promise<SetScratchpadAgentResponse> => ({
        stream: await answer({ agentBotId: botId, companionMode: "off" })(),
      })
    ),
    updateCompanionMode: vi.fn(
      async (_ws: string, _id: string, input: { companionMode: "on" | "off"; companionPersonaId?: string | null }) =>
        answer({ agentBotId: null, ...input })()
    ),
  }

  function RoutedPill() {
    const routeStreamId = useParams<{ streamId: string }>().streamId!
    const { stream: current } = useStreamOrDraft(WS, routeStreamId)
    if (!current) return null
    return <ScratchpadAgentPill workspaceId={WS} streamId={routeStreamId} stream={current} isDraft={current.isDraft} />
  }

  function Pill() {
    return (
      <Routes>
        <Route path="/w/:workspaceId/s/:streamId" element={<RoutedPill />} />
      </Routes>
    )
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      MemoryRouter,
      { initialEntries: [`/w/${WS}/s/${streamId}`] },
      createElement(
        SyncEngineContext.Provider,
        { value: { subscribeStream: vi.fn(), kickOperationQueue: vi.fn() } as never },
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ServicesProvider, {
            services: { streams: streams as unknown as StreamService },
            children: createElement(
              AuthContext.Provider,
              {
                value: {
                  user: { id: `workos_${ME}`, email: "kris@example.com", name: "Kris" },
                  activeWorkosUserId: `workos_${ME}`,
                  loading: false,
                  error: null,
                  login: vi.fn(),
                  logout: vi.fn(),
                  activateAccount: vi.fn(),
                  refetch: vi.fn(),
                },
              },
              createElement(PendingMessagesProvider, undefined, createElement(TooltipProvider, null, children))
            ),
          })
        )
      )
    )
  }

  const view = render(<Pill />, { wrapper: Wrapper })
  const remount = () => {
    view.unmount()
    render(<Pill />, { wrapper: Wrapper })
  }
  return { streams, remount, queryClient }
}

const pill = (name: RegExp) => screen.findByRole("button", { name })
const PI_BOX_NOT_CONNECTED = /^Pi Box\s*not connected$/

async function openAgentSelect(trigger: HTMLElement) {
  await userEvent.click(trigger)
  const select = await screen.findByRole("combobox", { name: "Agent" })
  await waitFor(() => expect(select).toBeEnabled())
  await userEvent.click(select)
  return screen.findByRole("listbox")
}

beforeEach(async () => {
  await Promise.all([clearWorkspaceActorTables(), clearStreams(), draftScratchpadsTable().clear()])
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

describe("ScratchpadAgentPill", () => {
  it("should offer only my personal, live, scratchpad-capable bots after the personas", async () => {
    await setup(LIVE)

    const listbox = await openAgentSelect(await pill(/companion is on/i))

    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual([
      expect.stringContaining("Ariadne"),
      expect.stringContaining("Coach"),
      expect.stringMatching(PI_BOX_NOT_CONNECTED),
    ])
  })

  it("should store a draft's bot pick, show it as On with the bot, and hide tool access", async () => {
    await setup(DRAFT)

    const listbox = await openAgentSelect(await pill(/companion is on/i))
    await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

    await pill(/^pi box is/i)
    expect(await draftScratchpadsTable().get(DRAFT)).toMatchObject({ agentBotId: "bot_mine", companionMode: "off" })
    expect(screen.getByRole("radio", { name: "On" })).toHaveAttribute("aria-checked", "true")
    expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Pi Box")
    expect(screen.queryByRole("switch", { name: /restrict tool access/i })).not.toBeInTheDocument()
  })

  describe("picking the Settings default bot", () => {
    beforeEach(() => {
      vi.spyOn(preferencesModule, "usePreferencesOptional").mockReturnValue({
        preferences: { userId: ME, defaultAgentBotId: "bot_mine", defaultAgentModel: "opus", lastAgentBotId: null },
        updatePreference: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof preferencesModule.usePreferencesOptional>)
    })

    it("should carry the Settings default model into a draft", async () => {
      await setup(DRAFT)

      const listbox = await openAgentSelect(await pill(/companion is on/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

      await pill(/^pi box is/i)
      expect(await draftScratchpadsTable().get(DRAFT)).toMatchObject({ agentBotId: "bot_mine", agentModel: "opus" })
    })

    it("should send the Settings default model with a live scratchpad's agent", async () => {
      const { streams } = await setup(LIVE)

      const listbox = await openAgentSelect(await pill(/companion is on/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

      await pill(/^pi box is/i)
      expect(streams.setAgent.mock.calls).toEqual([[WS, LIVE, { botId: "bot_mine", model: "opus" }]])
    })
  })

  it("should clear a draft's bot when a persona is picked", async () => {
    await setup(DRAFT)
    await draftScratchpadsTable().update(DRAFT, { agentBotId: "bot_mine", companionMode: "off" })

    const listbox = await openAgentSelect(await pill(/^pi box is/i))
    await userEvent.click(within(listbox).getByRole("option", { name: /coach/i }))

    await pill(/companion is on/i)
    const draft = await draftScratchpadsTable().get(DRAFT)
    expect({
      agentBotId: draft?.agentBotId,
      companionMode: draft?.companionMode,
      persona: draft?.companionPersonaId,
    }).toEqual({ agentBotId: undefined, companionMode: "on", persona: "persona_coach" })
  })

  it("should clear a draft's bot when Quiet is picked", async () => {
    await setup(DRAFT)
    await draftScratchpadsTable().update(DRAFT, { agentBotId: "bot_mine", companionMode: "off" })

    await userEvent.click(await pill(/^pi box is/i))
    await userEvent.click(await screen.findByRole("radio", { name: "Quiet" }))

    await pill(/quiet mode/i)
    const draft = await draftScratchpadsTable().get(DRAFT)
    expect({ agentBotId: draft?.agentBotId, companionMode: draft?.companionMode }).toEqual({
      agentBotId: undefined,
      companionMode: "off",
    })
  })

  it("should set a live scratchpad's bot with one agent call and show it from the answer", async () => {
    const { streams } = await setup(LIVE)

    const listbox = await openAgentSelect(await pill(/companion is on/i))
    await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

    await pill(/^pi box is/i)
    expect({ setAgent: streams.setAgent.mock.calls, companion: streams.updateCompanionMode.mock.calls }).toEqual({
      setAgent: [[WS, LIVE, { botId: "bot_mine" }]],
      companion: [],
    })
    expect((await streamsTable().get([WS, LIVE]))?.agentBotId).toBe("bot_mine")
  })

  it("should switch a live scratchpad from its bot to a persona with one companion call", async () => {
    const { streams } = await setup(LIVE, { stream: { agentBotId: "bot_mine", companionMode: "off" } })

    const listbox = await openAgentSelect(await pill(/^pi box is/i))
    await userEvent.click(within(listbox).getByRole("option", { name: /coach/i }))

    await pill(/companion is on/i)
    expect({ setAgent: streams.setAgent.mock.calls, companion: streams.updateCompanionMode.mock.calls }).toEqual({
      setAgent: [],
      companion: [[WS, LIVE, { companionMode: "on", companionPersonaId: "persona_coach" }]],
    })
  })

  it("should clear a live scratchpad's bot with one agent call when Quiet is picked", async () => {
    const { streams } = await setup(LIVE, { stream: { agentBotId: "bot_mine", companionMode: "off" } })

    await userEvent.click(await pill(/^pi box is/i))
    await userEvent.click(await screen.findByRole("radio", { name: "Quiet" }))

    await pill(/quiet mode/i)
    expect({ setAgent: streams.setAgent.mock.calls, companion: streams.updateCompanionMode.mock.calls }).toEqual({
      setAgent: [[WS, LIVE, { botId: null }]],
      companion: [],
    })
  })

  it("should not read a member bot as the agent when the scratchpad names none", async () => {
    await setup(LIVE, { botMemberIds: ["bot_mine"] })

    expect(await pill(/companion is on/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /pi box/i })).not.toBeInTheDocument()
  })

  it("should mark the bot connected when its starter was seen just now", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
    })

    expect(await pill(/^pi box is connected/i)).toBeInTheDocument()
  })

  it("should name the bot's connection state in the agent select's trigger and options", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
    })

    await userEvent.click(await pill(/^pi box is connected/i))
    const trigger = await screen.findByRole("combobox", { name: "Agent" })
    await waitFor(() => expect(trigger).toHaveTextContent(/^Pi Box\s*connected$/))
    await userEvent.click(trigger)

    expect(
      within(await screen.findByRole("listbox")).getByRole("option", { name: /^Pi Box\s*connected$/ })
    ).toBeInTheDocument()
  })

  it.each([
    ["can't start a session now", { sessionOnlyBotIds: ["bot_mine"] }, true],
    ["answers without a session", { sessionOnlyBotIds: [] }, false],
    [
      "has a session starter up",
      {
        sessionOnlyBotIds: ["bot_mine"],
        sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
      },
      false,
    ],
  ])("should offer a bot that %s only when picking it would work", async (_case, runtime: Setup, blocked) => {
    await setup(DRAFT, runtime)

    await userEvent.click(await pill(/companion is on/i))
    await userEvent.click(await screen.findByRole("combobox", { name: "Agent" }))
    const option = within(await screen.findByRole("listbox")).getByRole("option", { name: /^Pi Box/ })

    expect({
      disabled: option.hasAttribute("data-disabled"),
      reason: within(option).queryByText("Can't start right now") !== null,
    }).toEqual({ disabled: blocked, reason: blocked })
  })

  it("should mark the bot connected from the stored starter before the workspace bootstrap answers", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
      workspaceBootstrapPending: true,
    })

    expect(await pill(/^pi box is connected/i)).toBeInTheDocument()
  })

  it.each([
    ["stale", [{ botId: "bot_mine", lastSeenAt: "2026-01-01T00:00:00Z" }]],
    ["missing", [{ botId: "bot_plain", lastSeenAt: new Date().toISOString() }]],
  ])("should mark the bot not connected when its starter is %s", async (_case, sessionStarters) => {
    await setup(LIVE, { stream: { agentBotId: "bot_mine", companionMode: "off" }, sessionStarters })

    expect(await pill(/^pi box is not connected/i)).toBeInTheDocument()
  })

  it("should mute the bot once its starter goes stale, without any event", async () => {
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now)
    const almostStale = new Date(now - SUPERVISOR_HELD_PRESENCE_TTL_MS + 1_000).toISOString()
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      sessionStarters: [{ botId: "bot_mine", lastSeenAt: almostStale }],
    })

    expect(await pill(/^pi box is connected/i)).toBeInTheDocument()
    expect(
      await screen.findByRole("button", { name: /^pi box is not connected/i }, { timeout: 3_000 })
    ).toBeInTheDocument()
  })

  it("should name a bot that answers here but is no longer offered, without offering it", async () => {
    await setup(LIVE, { stream: { agentBotId: "bot_archived", companionMode: "off" } })

    await userEvent.click(await pill(/^old box is/i))
    const select = await screen.findByRole("combobox", { name: "Agent" })
    await waitFor(() => expect(select).toHaveTextContent("Old Box"))
    await userEvent.click(select)

    expect(
      within(await screen.findByRole("listbox")).queryByRole("option", { name: /^old box/i })
    ).not.toBeInTheDocument()
  })

  it("should not let a non-owner change the agent while the owner's bot answers", async () => {
    await setup(LIVE, { stream: { createdBy: "member_2", agentBotId: "bot_theirs", companionMode: "off" } })

    await userEvent.click(await pill(/^their box is/i))
    const select = await screen.findByRole("combobox", { name: "Agent" })

    expect({
      agent: select.textContent,
      agentDisabled: (select as HTMLButtonElement).disabled,
      quietDisabled: (screen.getByRole("radio", { name: "Quiet" }) as HTMLButtonElement).disabled,
    }).toEqual({
      agent: expect.stringMatching(/^Their Box\s*not connected$/),
      agentDisabled: true,
      quietDisabled: true,
    })
  })

  it("should offer a non-owner the personas but none of their bots", async () => {
    await setup(LIVE, { stream: { createdBy: "member_2" } })

    const listbox = await openAgentSelect(await pill(/companion is on/i))

    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual([expect.stringContaining("Ariadne"), expect.stringContaining("Coach")])
  })

  describe("last pick", () => {
    const updatePreference = vi.fn()

    beforeEach(() => {
      updatePreference.mockReset().mockResolvedValue(undefined)
      vi.spyOn(preferencesModule, "usePreferencesOptional").mockReturnValue({
        preferences: null,
        updatePreference,
      } as unknown as ReturnType<typeof preferencesModule.usePreferencesOptional>)
    })

    const lastPicks = () => updatePreference.mock.calls.map(([key, value]) => [key, value])

    it.each([DRAFT, LIVE])("should record a bot picked on %s as the last pick", async (streamId) => {
      await setup(streamId)

      const listbox = await openAgentSelect(await pill(/companion is on/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

      await pill(/^pi box is/i)
      expect(lastPicks()).toEqual([["lastAgentBotId", "bot_mine"]])
    })

    it.each([DRAFT, LIVE])("should clear the last pick when a persona replaces the bot on %s", async (streamId) => {
      await setup(streamId, { stream: { agentBotId: "bot_mine", companionMode: "off" } })
      if (streamId === DRAFT)
        await draftScratchpadsTable().update(DRAFT, { agentBotId: "bot_mine", companionMode: "off" })

      const listbox = await openAgentSelect(await pill(/^pi box is/i))
      await userEvent.click(within(listbox).getByRole("option", { name: /coach/i }))

      await pill(/companion is on/i)
      expect(lastPicks()).toEqual([["lastAgentBotId", null]])
    })

    it("should record nothing for Quiet or for a persona picked over the companion", async () => {
      await setup(LIVE, { stream: { agentBotId: "bot_mine", companionMode: "off" } })

      await userEvent.click(await pill(/^pi box is/i))
      await userEvent.click(await screen.findByRole("radio", { name: "Quiet" }))
      await pill(/quiet mode/i)
      const select = await screen.findByRole("combobox", { name: "Agent" })
      await userEvent.click(select)
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: /coach/i }))

      await waitFor(() => expect(screen.getByRole("combobox", { name: "Agent" })).toHaveTextContent("Coach"))
      expect(lastPicks()).toEqual([])
    })

    it("should keep a draft's bot pick when recording the last pick fails", async () => {
      updatePreference.mockRejectedValue(new Error("offline"))
      await setup(DRAFT)

      const listbox = await openAgentSelect(await pill(/companion is on/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

      await pill(/^pi box is/i)
      expect(await draftScratchpadsTable().get(DRAFT)).toMatchObject({ agentBotId: "bot_mine", companionMode: "off" })
    })

    it("should record no last pick when the live agent call fails", async () => {
      const { streams } = await setup(LIVE)
      streams.setAgent.mockRejectedValueOnce(new Error("refused"))

      const listbox = await openAgentSelect(await pill(/companion is on/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

      await waitFor(() => expect(streams.setAgent).toHaveBeenCalledTimes(1))
      expect(lastPicks()).toEqual([])
    })
  })

  describe("model and thinking", () => {
    const MODELS: CommandArgumentSuggestion[] = [
      { value: "opus", label: "Opus" },
      { value: "sonnet", label: "Sonnet" },
    ]
    const LEVELS: CommandArgumentSuggestion[] = [{ value: "low" }, { value: "high" }]
    const command = (name: string, suggestions: CommandArgumentSuggestion[]): CommandInfo => ({
      name,
      description: `Set the ${name}`,
      kind: "bot-runtime",
      args: [{ name, required: true, suggestions }],
    })
    const SESSION_COMMANDS = [command("model", MODELS), command("thinking", LEVELS)]
    const advertising = (overrides: Partial<BotSessionStarter> = {}) => [
      {
        botId: "bot_mine",
        lastSeenAt: new Date().toISOString(),
        modelSuggestions: MODELS,
        commands: SESSION_COMMANDS,
        startModel: "sonnet",
        startThinkingLevel: "high",
        ...overrides,
      },
    ]
    const BOT_ANSWERS = { agentBotId: "bot_mine", companionMode: "off" } as const
    const LIVE_SESSION = {
      stream: BOT_ANSWERS,
      commands: SESSION_COMMANDS,
      sessionStarters: advertising(),
      botRuntimePresence: {
        bot_mine: {
          botId: "bot_mine",
          status: "available" as const,
          currentModel: "opus",
          currentThinkingLevel: "low",
        },
      },
    }

    const storedModel = async () => (await draftScratchpadsTable().get(DRAFT))?.agentModel

    async function openCard(pillName: RegExp = /^pi box is/i) {
      await userEvent.click(await pill(pillName))
      return {
        model: await screen.findByRole("combobox", { name: "Model" }),
        thinking: await screen.findByRole("combobox", { name: "Thinking" }),
      }
    }

    async function pickModel(name: string) {
      const { model } = await openCard()
      await userEvent.click(model)
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name }))
      return model
    }

    const queuedDispatches = () => pendingOperationsTable().where("type").equals("dispatch_command").toArray()
    const queuedCommands = async () =>
      (await queuedDispatches()).map(({ payload }) => ({
        streamId: payload.streamId,
        command: payload.command,
        createsScratchpad: payload.streamCreation !== undefined,
      }))

    beforeEach(async () => {
      await Promise.all([pendingOperationsTable().clear(), eventsTable().clear()])
    })

    it("should show a draft's start model and thinking level from its bot's starter", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising() })

      const { model, thinking } = await openCard()

      expect({ model: model.textContent, thinking: thinking.textContent }).toEqual({
        model: "Sonnet",
        thinking: "High",
      })
    })

    it("should offer only the command's suggestions, below the agent select", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising() })

      const { model, thinking } = await openCard()
      await userEvent.click(thinking)
      const options = within(await screen.findByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent)
      await userEvent.keyboard("{Escape}")

      expect({ options, order: screen.getAllByRole("combobox") }).toEqual({
        options: ["Low", "High"],
        order: [screen.getByRole("combobox", { name: "Agent" }), model, thinking],
      })
    })

    it("should open the model list from the keyboard, narrow it to what is typed and store the pick", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising() })

      const { model } = await openCard()
      model.focus()
      await userEvent.keyboard("{ArrowDown}")
      await userEvent.type(await screen.findByPlaceholderText("Search models"), "opu")
      const narrowed = within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent)
      await userEvent.keyboard("{Enter}")

      await waitFor(async () => expect(await storedModel()).toBe("opus"))
      expect({ narrowed, shown: model.textContent }).toEqual({ narrowed: ["Opus"], shown: "Opus" })
    })

    it("should name a model's provider beside it, and tell same-named models without one apart", async () => {
      const models: CommandArgumentSuggestion[] = [
        { value: "codex::sol", label: "Sol", description: "Codex", provider: "Codex" },
        { value: "go/kimi", label: "Kimi", provider: "go" },
        { value: "claude::fable", label: "Fable", description: "Claude" },
        { value: "opencode::fable", label: "Fable", description: "OpenCode" },
        { value: "codex/luna", label: "Luna" },
        { value: "go/luna", label: "Luna" },
        { value: "haiku", label: "Haiku", description: "Fastest for quick answers" },
      ]
      await setup(DRAFT, {
        draft: BOT_ANSWERS,
        sessionStarters: advertising({ modelSuggestions: models, startModel: "codex::sol" }),
      })

      const { model } = await openCard()
      const before = model.textContent
      await userEvent.click(model)
      const search = await screen.findByPlaceholderText("Search models")
      const options = () =>
        within(screen.getByRole("listbox"))
          .getAllByRole("option")
          .map((option) => option.textContent)
      const offered = options()
      await userEvent.type(search, "openc")
      const narrowed = options()
      await userEvent.keyboard("{Enter}")

      await waitFor(async () => expect(await storedModel()).toBe("opencode::fable"))
      expect({ before, offered, narrowed, after: model.textContent }).toEqual({
        before: "Sol (Codex)",
        offered: [
          "SolCodex",
          "Kimigo",
          "FableClaude",
          "FableOpenCode",
          "Lunacodex/luna",
          "Lunago/luna",
          "HaikuFastest for quick answers",
        ],
        narrowed: ["FableOpenCode"],
        after: "Fable (OpenCode)",
      })
    })

    it("should show the draft's own model and no thinking level when it differs from the start model", async () => {
      await setup(DRAFT, { draft: { ...BOT_ANSWERS, agentModel: "opus" }, sessionStarters: advertising() })

      const { model, thinking } = await openCard()

      expect({ model: model.textContent, thinking: thinking.textContent }).toEqual({
        model: "Opus",
        thinking: "Automatic",
      })
    })

    it("should show a start model no option matches as Automatic, and name such a thinking level", async () => {
      await setup(DRAFT, {
        draft: BOT_ANSWERS,
        sessionStarters: advertising({ startModel: "retired-model", startThinkingLevel: "max" }),
      })

      const { model, thinking } = await openCard()

      expect({ model: model.textContent, thinking: thinking.textContent }).toEqual({
        model: "Automatic",
        thinking: "Max",
      })
    })

    it("should let a draft go back to Automatic when its bot's starter names no start model", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising({ startModel: null }) })

      const model = await pickModel("Opus")
      await waitFor(async () => expect(await storedModel()).toBe("opus"))
      await userEvent.click(model)
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Automatic" }))

      await waitFor(async () =>
        expect({ shown: model.textContent, storedModel: await storedModel() }).toEqual({
          shown: "Automatic",
          storedModel: undefined,
        })
      )
      expect(await queuedCommands()).toEqual([])
    })

    it("should show a live session's current model and thinking level over the starter's", async () => {
      await setup(LIVE, LIVE_SESSION)

      const { model, thinking } = await openCard(/^pi box is connected/i)

      expect({ model: model.textContent, thinking: thinking.textContent }).toEqual({ model: "Opus", thinking: "Low" })
    })

    it("should store a draft's model pick and show it at once, without queueing a command", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising() })

      const model = await pickModel("Opus")

      await waitFor(async () =>
        expect({ shown: model.textContent, storedModel: await storedModel() }).toEqual({
          shown: "Opus",
          storedModel: "opus",
        })
      )
      expect(await queuedCommands()).toEqual([])
    })

    it("should queue /model for a live scratchpad and show the pick at once", async () => {
      await setup(LIVE, LIVE_SESSION)

      const model = await pickModel("Sonnet")

      await waitFor(async () =>
        expect(await queuedCommands()).toEqual([{ streamId: LIVE, command: "/model sonnet", createsScratchpad: false }])
      )
      await waitFor(() => expect(model.textContent).toBe("Sonnet"))
    })

    it("should queue /thinking for a draft, creating the scratchpad", async () => {
      await setup(DRAFT, { draft: BOT_ANSWERS, sessionStarters: advertising() })

      const { thinking } = await openCard()
      await userEvent.click(thinking)
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Low" }))

      await waitFor(async () =>
        expect(await queuedCommands()).toEqual([{ streamId: DRAFT, command: "/thinking low", createsScratchpad: true }])
      )
    })

    it("should return the control to the session's model when the command fails", async () => {
      await setup(LIVE, LIVE_SESSION)

      const model = await pickModel("Sonnet")
      const operation = await waitFor(async () => {
        const [queued] = await queuedDispatches()
        expect(queued).toBeDefined()
        return queued!
      })
      await waitFor(() => expect(model.textContent).toBe("Sonnet"))
      const commandId = operation.payload.optimisticEventId as string
      await eventsTable().put({
        id: `${commandId}:failed`,
        workspaceId: WS,
        streamId: LIVE,
        sequence: "2",
        eventType: "command_failed",
        payload: { commandId, error: "Unknown model" },
        actorId: ME,
        actorType: "user",
        createdAt: new Date().toISOString(),
        _sequenceNum: 2,
        _status: "failed",
        _cachedAt: Date.now(),
      })

      await waitFor(() => expect(model.textContent).toBe("Opus"))
    })

    function commandEvent(eventType: string, sequence: number, payload: Record<string, unknown>) {
      return {
        id: `evt_${eventType}_${sequence}`,
        workspaceId: WS,
        streamId: LIVE,
        sequence: String(sequence),
        eventType,
        payload,
        actorId: ME,
        actorType: "user",
        createdAt: "2026-03-01T10:00:00Z",
        _sequenceNum: sequence,
        _cachedAt: 1,
      } as never
    }

    it.each([
      ["dispatched", "opus", "2026-03-01T10:00:01Z", "Sonnet"],
      ["completed", "opus", "2026-03-01T10:00:01Z", "Opus"],
      ["completed", "opus", "2026-03-01T09:59:59Z", "Sonnet"],
      ["completed", undefined, "2026-03-01T10:00:01Z", "Sonnet"],
      ["failed", "opus", "2026-03-01T10:00:01Z", "Opus"],
    ] as const)(
      "should show a %s /model sonnet, with the session reporting %s as of %s, as %s",
      async (status, currentModel, lastSeenAt, shown) => {
        await eventsTable().bulkPut([
          commandEvent("command_dispatched", 5, { commandId: "cmd_1", name: "model", args: "sonnet" }),
          ...(status === "dispatched"
            ? []
            : [commandEvent(`command_${status}`, 6, { commandId: "cmd_1", error: "Unknown model" })]),
        ])
        await setup(LIVE, {
          ...LIVE_SESSION,
          botRuntimePresence: {
            bot_mine: { botId: "bot_mine", status: "available", currentModel, currentThinkingLevel: "low", lastSeenAt },
          },
        })

        const { model } = await openCard(/^pi box is connected/i)

        await waitFor(() => expect(model.textContent).toBe(shown))
      }
    )

    it("should create the scratchpad on the draft's picked model, keep the card open and queue the next pick for the real scratchpad", async () => {
      const draftId = "draft_promoted"
      const realId = "stream_promoted"
      const promoted = liveStream({ ...BOT_ANSWERS, id: realId })
      const create = vi.fn(async () => promoted)
      const { queryClient } = await setup(draftId, { draft: BOT_ANSWERS, sessionStarters: advertising() })
      queryClient.setQueryData(streamKeys.bootstrap(WS, realId), {
        stream: promoted,
        events: [],
        members: [],
        botMemberIds: [],
        botRuntimePresence: { bot_mine: { botId: "bot_mine", status: "available", currentModel: "opus" } },
        commands: SESSION_COMMANDS,
        membership: null,
        latestSequence: "0",
      })

      await pickModel("Opus")
      await userEvent.click(screen.getByRole("combobox", { name: "Thinking" }))
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Low" }))
      const [operation] = await waitFor(async () => {
        const queued = await queuedDispatches()
        expect(queued).toHaveLength(1)
        return queued
      })
      const { streamCreation, draftId: queuedDraftId, ...dispatch } = operation!.payload
      await act(async () => {
        await promoteDraft(
          {
            workspaceId: WS,
            draftStreamId: draftId,
            draftId: queuedDraftId as string,
            creation: streamCreation as DraftPromotionRequest["creation"],
            optimisticEventId: dispatch.optimisticEventId as string,
            recordPromotion: (id) =>
              pendingOperationsTable().update(operation!.id, { payload: { ...dispatch, streamId: id } }),
          },
          {
            streamService: { create },
            syncEngine: { subscribeStream: async () => undefined, kickOperationQueue: () => undefined },
            queryClient,
          },
          eventsTable().db as Parameters<typeof promoteDraft>[2],
          { isRetired: () => false }
        )
      })

      expect(create).toHaveBeenCalledWith(WS, expect.objectContaining({ agentBotId: "bot_mine", agentModel: "opus" }))
      await waitFor(() =>
        expect({
          model: screen.getByRole("combobox", { name: "Model" }).textContent,
          thinking: screen.getByRole("combobox", { name: "Thinking" }).textContent,
        }).toEqual({ model: "Opus", thinking: "Low" })
      )
      await userEvent.click(screen.getByRole("combobox", { name: "Model" }))
      await userEvent.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Sonnet" }))

      await waitFor(async () =>
        expect(await queuedCommands()).toEqual([
          { streamId: realId, command: "/thinking low", createsScratchpad: false },
          { streamId: realId, command: "/model sonnet", createsScratchpad: false },
        ])
      )
      await waitFor(() => expect(screen.getByRole("combobox", { name: "Model" }).textContent).toBe("Sonnet"))
    })

    it.each([
      [
        "a draft whose starter offers neither models nor commands",
        DRAFT,
        { draft: BOT_ANSWERS, sessionStarters: advertising({ commands: [], modelSuggestions: [] }) },
      ],
      ["a live scratchpad whose commands have neither", LIVE, { ...LIVE_SESSION, commands: [] }],
    ])("should show neither row for %s", async (_case, streamId, opts: Setup) => {
      await setup(streamId, opts)

      await userEvent.click(await pill(/^pi box is/i))
      await screen.findByRole("combobox", { name: "Agent" })

      expect({
        model: screen.queryByRole("combobox", { name: "Model" }),
        thinking: screen.queryByRole("combobox", { name: "Thinking" }),
      }).toEqual({ model: null, thinking: null })
    })

    it("should clear a draft's model when a persona replaces its bot", async () => {
      await setup(DRAFT, { draft: { ...BOT_ANSWERS, agentModel: "opus" }, sessionStarters: advertising() })

      const listbox = await openAgentSelect(await pill(/^pi box is/i))
      await userEvent.click(within(listbox).getByRole("option", { name: /coach/i }))

      await pill(/companion is on/i)
      expect(await storedModel()).toBeUndefined()
    })

    it("should clear a draft's model when Quiet replaces its bot", async () => {
      await setup(DRAFT, { draft: { ...BOT_ANSWERS, agentModel: "opus" }, sessionStarters: advertising() })

      await userEvent.click(await pill(/^pi box is/i))
      await userEvent.click(await screen.findByRole("radio", { name: "Quiet" }))

      await pill(/quiet mode/i)
      expect(await storedModel()).toBeUndefined()
    })

    it("should clear a draft's model when another bot replaces its bot", async () => {
      await setup(DRAFT, { draft: { ...BOT_ANSWERS, agentModel: "opus" }, sessionStarters: advertising() })
      await botsTable().put(bot("bot_other", "Mac Box"))

      const listbox = await openAgentSelect(await pill(/^pi box is/i))
      await userEvent.click(within(listbox).getByRole("option", { name: /^Mac Box/ }))

      await pill(/^mac box is/i)
      const draft = await draftScratchpadsTable().get(DRAFT)
      expect({ agentBotId: draft?.agentBotId, agentModel: draft?.agentModel }).toEqual({
        agentBotId: "bot_other",
        agentModel: undefined,
      })
    })
  })

  describe("encrypted scratchpad", () => {
    const ENCRYPTED: Partial<Stream> = { e2eEnabled: true, e2eActors: [] }
    const OWNER_KEY_ID = "e2ek_owner"
    const BOT_KEY_ID = "rek_bot"
    let ownerKey: UserIdentityKey
    let botKey: UserIdentityKey

    beforeEach(async () => {
      ownerKey = await generateUIK()
      botKey = await generateUIK()
    })

    function keysAre(status: "unlocked" | "locked") {
      const unlocked = status === "unlocked"
      vi.spyOn(e2eSession, "getE2eSessionState").mockReturnValue({
        status,
        keyId: unlocked ? OWNER_KEY_ID : null,
        publicKey: unlocked ? ownerKey.publicKey : null,
        privateKey: unlocked ? ownerKey.privateKey : null,
        deviceTrusted: true,
        error: null,
      })
    }

    async function setupEncrypted(keyRoll: "to-bot" | null) {
      const view = await setup(LIVE, { stream: ENCRYPTED })
      view.streams.setAgent.mockImplementationOnce(async (_ws, _id, { botId }) => ({
        stream: liveStream({
          ...ENCRYPTED,
          agentBotId: botId,
          companionMode: "off",
          e2eActors: [{ kind: "bot", actorId: "bot_mine" }],
        }),
        keyRoll: keyRoll && {
          nextGeneration: 1,
          recipients: [
            { recipientKeyId: BOT_KEY_ID, recipientKind: "bot", publicKey: bytesToBase64(botKey.publicKey) },
          ],
        },
      }))
      return view
    }

    async function pickPiBox() {
      const listbox = await openAgentSelect(await pill(/end-to-end encrypted/i))
      await userEvent.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))
      await pill(/^pi box is/i)
    }

    function openRolledKey(input: E2eKeyRollInput, recipientKeyId: string, privateKey: CryptoKey) {
      const wrap = input.wraps.find((w) => w.recipientKeyId === recipientKeyId)!
      return unwrapStreamKey({
        enc: base64ToBytes(wrap.wrapEnc),
        ct: base64ToBytes(wrap.wrapCt),
        recipientPrivateKey: privateKey,
        aad: buildWrapAad({ streamId: LIVE, keyGeneration: input.keyGeneration, recipientKeyId }),
      })
    }

    it("should offer Ariadne and my bots on an encrypted scratchpad", async () => {
      await setup(LIVE, { stream: ENCRYPTED })

      const listbox = await openAgentSelect(await pill(/end-to-end encrypted/i))

      expect(
        within(listbox)
          .getAllByRole("option")
          .map((option) => option.textContent)
      ).toEqual([expect.stringContaining("Ariadne"), expect.stringMatching(PI_BOX_NOT_CONNECTED)])
    })

    it("should show the picked bot from the answer and wrap a new key generation the bot can open", async () => {
      keysAre("unlocked")
      const roll = vi.spyOn(e2eKeyWrapsApi, "roll").mockResolvedValue()
      const { streams } = await setupEncrypted("to-bot")

      await pickPiBox()

      await waitFor(() => expect(roll).toHaveBeenCalledTimes(1))
      const input = roll.mock.calls[0]![2]
      expect({
        setAgent: streams.setAgent.mock.calls,
        actors: (await streamsTable().get([WS, LIVE]))?.e2eActors,
        generation: input.keyGeneration,
        recipients: input.wraps.map((w) => [w.recipientKeyId, w.recipientKind]),
        botOpens: await openRolledKey(input, BOT_KEY_ID, botKey.privateKey),
      }).toEqual({
        setAgent: [[WS, LIVE, { botId: "bot_mine" }]],
        actors: [{ kind: "bot", actorId: "bot_mine" }],
        generation: 1,
        recipients: [
          [OWNER_KEY_ID, "user"],
          [BOT_KEY_ID, "bot"],
        ],
        botOpens: await openRolledKey(input, OWNER_KEY_ID, ownerKey.privateKey),
      })
    })

    it("should keep the bot and warn the way an invite does when my keys are locked", async () => {
      keysAre("locked")
      const roll = vi.spyOn(e2eKeyWrapsApi, "roll")
      const warning = vi.spyOn(toast, "warning").mockReturnValue("w1")
      await setupEncrypted("to-bot")

      await pickPiBox()

      await waitFor(() => expect(warning).toHaveBeenCalled())
      expect({ warnings: warning.mock.calls, rolls: roll.mock.calls }).toEqual({
        warnings: [["Agent invited — unlock this scratchpad's encryption to grant it access."]],
        rolls: [],
      })
    })

    it("should wrap nothing when the answer brings no key roll", async () => {
      keysAre("unlocked")
      const roll = vi.spyOn(e2eKeyWrapsApi, "roll")
      const warning = vi.spyOn(toast, "warning")
      await setupEncrypted(null)

      await pickPiBox()

      expect({ rolls: roll.mock.calls, warnings: warning.mock.calls }).toEqual({ rolls: [], warnings: [] })
    })

    it("should keep the bot shown and report the error when the key wrap fails", async () => {
      keysAre("unlocked")
      vi.spyOn(e2eKeyWrapsApi, "roll").mockRejectedValue(new Error("Key roll refused"))
      const error = vi.spyOn(toast, "error").mockReturnValue("e1")
      await setupEncrypted("to-bot")

      await pickPiBox()

      await waitFor(() => expect(error.mock.calls).toEqual([["Key roll refused"]]))
      expect((await streamsTable().get([WS, LIVE]))?.agentBotId).toBe("bot_mine")
    })

    it("should record the bot as the last pick and show its status dot as on a plain scratchpad", async () => {
      keysAre("unlocked")
      vi.spyOn(e2eKeyWrapsApi, "roll").mockResolvedValue()
      const updatePreference = vi.fn().mockResolvedValue(undefined)
      vi.spyOn(preferencesModule, "usePreferencesOptional").mockReturnValue({
        preferences: null,
        updatePreference,
      } as unknown as ReturnType<typeof preferencesModule.usePreferencesOptional>)
      const view = await setup(LIVE, {
        stream: ENCRYPTED,
        sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
      })
      view.streams.setAgent.mockImplementationOnce(async (_ws, _id, { botId }) => ({
        stream: liveStream({ ...ENCRYPTED, agentBotId: botId, companionMode: "off" }),
        keyRoll: null,
      }))

      const listbox = await openAgentSelect(await pill(/end-to-end encrypted/i))
      await userEvent.click(within(listbox).getByRole("option", { name: /^Pi Box\s*connected$/ }))

      expect(await pill(/^pi box is connected/i)).toBeInTheDocument()
      expect(updatePreference.mock.calls.map(([key, value]) => [key, value])).toEqual([["lastAgentBotId", "bot_mine"]])
    })

    function mockEnclaveInvite(calls: string[]) {
      return vi.spyOn(e2eActorsApi, "invite").mockImplementation(async (_ws, _id, kind) => {
        calls.push(`invite:${kind}`)
        return {
          stream: liveStream({ ...ENCRYPTED, e2eActors: [{ kind: "enclave", actorId: "enclave" }] }),
          keyRoll: null,
        }
      })
    }

    it("should invite Ariadne's enclave before turning the companion on when handing a bot-seeded scratchpad back to Ariadne", async () => {
      const calls: string[] = []
      mockEnclaveInvite(calls)
      const { streams } = await setup(LIVE, { stream: { ...ENCRYPTED, agentBotId: "bot_mine", companionMode: "off" } })
      streams.updateCompanionMode.mockImplementationOnce(async (_ws, _id, input) => {
        calls.push("companion")
        return liveStream({ ...ENCRYPTED, agentBotId: null, ...input })
      })

      const listbox = await openAgentSelect(await pill(/^pi box is/i))
      await userEvent.click(within(listbox).getByRole("option", { name: /ariadne/i }))

      await pill(/end-to-end encrypted/i)
      expect({
        calls,
        setAgent: streams.setAgent.mock.calls,
        companion: streams.updateCompanionMode.mock.calls,
      }).toEqual({
        calls: ["invite:enclave", "companion"],
        setAgent: [],
        companion: [[WS, LIVE, { companionMode: "on", companionPersonaId: "persona_ariadne" }]],
      })
    })

    it("should invite the enclave when switching an encrypted scratchpad from Quiet to On", async () => {
      const calls: string[] = []
      mockEnclaveInvite(calls)
      const { streams } = await setup(LIVE, { stream: { ...ENCRYPTED, companionMode: "off" } })

      await userEvent.click(await pill(/end-to-end encrypted/i))
      await userEvent.click(await screen.findByRole("radio", { name: "On" }))

      await waitFor(() => expect(streams.updateCompanionMode).toHaveBeenCalled())
      expect({ calls, companion: streams.updateCompanionMode.mock.calls }).toEqual({
        calls: ["invite:enclave"],
        companion: [[WS, LIVE, { companionMode: "on" }]],
      })
    })

    it("should not invite the enclave again when it is already in the scratchpad", async () => {
      const calls: string[] = []
      const invite = mockEnclaveInvite(calls)
      const { streams } = await setup(LIVE, {
        stream: { ...ENCRYPTED, e2eActors: [{ kind: "enclave", actorId: "enclave" }], companionMode: "off" },
      })

      await userEvent.click(await pill(/end-to-end encrypted/i))
      await userEvent.click(await screen.findByRole("radio", { name: "On" }))

      await waitFor(() => expect(streams.updateCompanionMode).toHaveBeenCalled())
      expect(invite).not.toHaveBeenCalled()
    })

    it("should leave the companion off when inviting the enclave fails", async () => {
      vi.spyOn(e2eActorsApi, "invite").mockRejectedValue(new Error("Enclave unavailable"))
      const error = vi.spyOn(toast, "error").mockReturnValue("e1")
      const { streams } = await setup(LIVE, { stream: { ...ENCRYPTED, companionMode: "off" } })

      await userEvent.click(await pill(/end-to-end encrypted/i))
      await userEvent.click(await screen.findByRole("radio", { name: "On" }))

      await waitFor(() => expect(error.mock.calls).toEqual([["Enclave unavailable"]]))
      expect(streams.updateCompanionMode).not.toHaveBeenCalled()
    })
  })

  it("should show a stopped session as connected while a fresh starter can start it again", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      botRuntimePresence: { bot_mine: { status: "offline" } },
      sessionStarters: [{ botId: "bot_mine", lastSeenAt: new Date().toISOString() }],
    })

    expect(await pill(/^pi box is connected/i)).toBeInTheDocument()
  })

  it("should show a live session as connected in the picker too when its starter is gone", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      botRuntimePresence: { bot_mine: { status: "available" } },
    })

    await userEvent.click(await pill(/^pi box is connected/i))
    await userEvent.click(await screen.findByRole("combobox", { name: "Agent" }))

    expect(
      within(await screen.findByRole("listbox")).getByRole("option", { name: /^pi box\s*connected/i })
    ).toBeInTheDocument()
  })

  it("should show a stopped session as not connected when no starter can start it", async () => {
    await setup(LIVE, {
      stream: { agentBotId: "bot_mine", companionMode: "off" },
      botRuntimePresence: { bot_mine: { status: "offline" } },
    })

    expect(await pill(/^pi box is not connected/i)).toBeInTheDocument()
  })
})
