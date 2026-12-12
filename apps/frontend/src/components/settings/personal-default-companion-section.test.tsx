import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { BotTraits, DEFAULT_USER_PREFERENCES, type PersonaListItem } from "@threahq/types"
import { AuthContext } from "@/auth/context"
import * as contextsModule from "@/contexts"
import * as preferencesModule from "@/contexts/preferences-context"
import { SettingsProvider } from "@/contexts/settings-context"
import * as rosterHooks from "@/hooks/use-companion-roster"
import * as defaultCompanionHooks from "@/hooks/use-default-companion-persona"
import * as emojiHooks from "@/hooks/use-workspace-emoji"
import { botsTable, clearWorkspaceActorTables, seedWorkspaceUser, type CachedBot } from "@/test/workspace-rows"
import { PersonalDefaultCompanionSection } from "./ai-settings"
import { settingDef } from "./settings-registry"
import { settingReset } from "./setting-defaults"

const WS = "ws_1"
const ME = "member_1"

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

function bot(id: string, name: string, overrides: Partial<CachedBot> = {}): CachedBot {
  return {
    id,
    workspaceId: WS,
    type: "personal",
    ownerUserId: ME,
    traits: [BotTraits.ACTIVE_SCRATCHPAD],
    slug: id,
    name,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    archivedAt: null,
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
    ...overrides,
  }
}

const ARIADNE = persona({ id: "persona_ariadne", slug: "ariadne", name: "Ariadne", kind: "builtin" })
const COACH = persona({ id: "persona_coach", slug: "coach", name: "Coach", avatarEmoji: "🏋️" })

const updatePreference = vi.fn().mockResolvedValue(undefined)
const updatePreferences = vi.fn().mockResolvedValue(undefined)

function mockPreferences(defaultCompanionPersonaId: string | null, defaultAgentBotId: string | null = null) {
  const value = {
    preferences: { userId: ME, defaultCompanionPersonaId, defaultAgentBotId },
    updatePreference,
    updatePreferences,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue(value)
  vi.spyOn(preferencesModule, "usePreferencesOptional").mockReturnValue(value)
}

function renderSection(path = "/w/ws_1") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={{
            user: { id: `workos_${ME}`, email: "kris@example.com", name: "Kris" },
            activeWorkosUserId: `workos_${ME}`,
            loading: false,
            error: null,
            login: vi.fn(),
            logout: vi.fn(),
            activateAccount: vi.fn(),
            refetch: vi.fn(),
          }}
        >
          <MemoryRouter initialEntries={[path]}>
            <SettingsProvider>{children}</SettingsProvider>
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  }
  return render(<PersonalDefaultCompanionSection workspaceId={WS} />, { wrapper: Wrapper })
}

const row = () => screen.getByRole("combobox", { name: settingDef("default-companion").label })
const PI_BOX_NOT_CONNECTED = /^Pi Box\s*not connected$/

describe("PersonalDefaultCompanionSection", () => {
  beforeEach(async () => {
    updatePreference.mockClear()
    updatePreferences.mockClear()
    await clearWorkspaceActorTables()
    await seedWorkspaceUser(WS, ME, "Kris")
    await botsTable().bulkPut([
      bot("bot_mine", "Pi Box"),
      bot("bot_archived", "Old Box", { archivedAt: "2026-03-02T10:00:00Z" }),
      bot("bot_theirs", "Their Box", { ownerUserId: "member_2" }),
    ])
    vi.spyOn(rosterHooks, "useCompanionRoster").mockReturnValue([ARIADNE, COACH])
    vi.spyOn(defaultCompanionHooks, "useDefaultCompanionPersona").mockReturnValue({
      effectiveDefault: ARIADNE,
      workspaceDefault: ARIADNE,
      personalDefault: undefined,
    })
    vi.spyOn(emojiHooks, "useWorkspaceEmoji").mockReturnValue({
      toEmoji: (shortcode: string) => shortcode,
    } as unknown as ReturnType<typeof emojiHooks.useWorkspaceEmoji>)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should store the picked persona and clear the default and last bots when a persona is picked", async () => {
    mockPreferences(null)
    const user = userEvent.setup()
    renderSection()

    await user.click(row())
    await user.click(await screen.findByRole("option", { name: /Coach/i }))

    expect({ single: updatePreference.mock.calls, both: updatePreferences.mock.calls }).toEqual({
      single: [],
      both: [[{ defaultCompanionPersonaId: "persona_coach", defaultAgentBotId: null, lastAgentBotId: null }]],
    })
  })

  it("should store null when the workspace-default row is picked", async () => {
    mockPreferences("persona_coach")
    const user = userEvent.setup()
    renderSection()

    await user.click(row())
    await user.click(await screen.findByRole("option", { name: /Workspace default/i }))

    expect(updatePreferences.mock.calls).toEqual([
      [{ defaultCompanionPersonaId: null, defaultAgentBotId: null, lastAgentBotId: null }],
    ])
  })

  it("should reset the default persona, default bot and last bot together", () => {
    expect(
      settingReset("default-companion", {
        ...DEFAULT_USER_PREFERENCES,
        defaultCompanionPersonaId: "persona_coach",
        defaultAgentBotId: "bot_mine",
        lastAgentBotId: "bot_mine",
      })
    ).toEqual({ defaultCompanionPersonaId: null, defaultAgentBotId: null, lastAgentBotId: null })
  })

  it("degrades an archived (off-roster) override to the workspace-default option", () => {
    mockPreferences("persona_archived")
    renderSection()
    expect(row()).toHaveTextContent(/^\W*Ariadne\s*Workspace default$/)
  })

  it("should offer only my eligible bots and set the default bot without touching the persona", async () => {
    mockPreferences("persona_coach")
    const user = userEvent.setup()
    renderSection()

    await user.click(row())
    const listbox = await screen.findByRole("listbox")
    await waitFor(() => expect(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED })).toBeInTheDocument())
    const offered = within(listbox)
      .getAllByRole("option")
      .map((option) => option.textContent)
    await user.click(within(listbox).getByRole("option", { name: PI_BOX_NOT_CONNECTED }))

    expect({ offered, single: updatePreference.mock.calls, both: updatePreferences.mock.calls }).toEqual({
      offered: [
        expect.stringContaining("Ariadne"),
        expect.stringContaining("Ariadne"),
        "Coach",
        expect.stringMatching(PI_BOX_NOT_CONNECTED),
      ],
      single: [["defaultAgentBotId", "bot_mine"]],
      both: [],
    })
  })

  it("should show the default bot when it is still eligible", async () => {
    mockPreferences("persona_coach", "bot_mine")
    renderSection()

    await waitFor(() => expect(row()).toHaveTextContent("Pi Box"))
  })

  it("should show the persona when the default bot is archived, as new scratchpads skip it", async () => {
    mockPreferences("persona_coach", "bot_archived")
    const user = userEvent.setup()
    renderSection()

    await user.click(row())
    await within(await screen.findByRole("listbox")).findByRole("option", { name: PI_BOX_NOT_CONNECTED })
    await user.keyboard("{Escape}")

    expect(row()).toHaveTextContent(/^\W*Coach$/)
  })
})
