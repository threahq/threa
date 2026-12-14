import type { ContextType, ReactNode } from "react"
import { it, expect, vi, beforeEach, afterEach } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { EmojiEntry } from "@threahq/types"
import { spyOnExport } from "@/test/spy"
import { workspaceUsersTable } from "@/test/workspace-rows"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import * as workspacesModule from "@/hooks/use-workspaces"
import { MemoryRouter } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import { AuthContext } from "@/auth"
import { resetWorkspaceStoreCache, seedWorkspaceCache } from "@/stores/workspace-store"
import { VirtuosoMockContext } from "react-virtuoso"
import { ReactionEmojiPicker } from "./reaction-emoji-picker"

const PARROT: EmojiEntry = {
  shortcode: "party_parrot",
  emoji: ":party_parrot:",
  type: "custom",
  group: "custom",
  order: 0,
  aliases: ["party_parrot"],
  keywords: [],
  imageUrl: "https://cdn.example/party_parrot.png",
}
const TADA: EmojiEntry = {
  shortcode: "tada",
  emoji: "🎉",
  type: "native",
  group: "activities",
  order: 1,
  aliases: ["tada"],
  keywords: [],
}

beforeEach(() => {
  vi.spyOn(workspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
    emojis: [TADA, PARROT],
    emojiWeights: {},
  })) as never)
})

function VirtuosoWrapper({ children }: { children: ReactNode }) {
  return (
    <VirtuosoMockContext.Provider value={{ viewportHeight: 400, itemHeight: 34 }}>
      {children}
    </VirtuosoMockContext.Provider>
  )
}

afterEach(async () => {
  await workspaceUsersTable().clear()
  resetWorkspaceStoreCache()
  cleanup()
  vi.restoreAllMocks()
})

it("offers a custom emoji as its image and selects it as :name:", async () => {
  const onSelect = vi.fn()
  render(<ReactionEmojiPicker workspaceId="ws_1" onSelect={onSelect} open onOpenChange={() => undefined} />, {
    wrapper: VirtuosoWrapper,
  })
  const option = await screen.findByRole("option", { name: ":party_parrot:" })
  const src = option.querySelector("img")?.getAttribute("src")
  fireEvent.click(option)
  expect({ src, selected: onSelect.mock.calls }).toEqual({ src: PARROT.imageUrl, selected: [[":party_parrot:"]] })
})

it("should keep the viewer's own reaction as a placeholder they can tap to remove when its custom emoji was deleted", async () => {
  const onSelect = vi.fn()
  render(
    <ReactionEmojiPicker
      workspaceId="ws_1"
      onSelect={onSelect}
      activeShortcodes={new Set(["gone_parrot"])}
      allReactionShortcodes={new Set(["gone_parrot", "tada", "others_gone"])}
      open
      onOpenChange={() => undefined}
    />,
    { wrapper: VirtuosoWrapper }
  )
  const option = await screen.findByRole("option", { name: ":gone_parrot:" })
  const placeholder = option.querySelector('[role="img"]')?.getAttribute("aria-label")
  fireEvent.click(option)
  expect({
    placeholder,
    text: option.textContent,
    othersDeleted: screen.queryByRole("option", { name: ":others_gone:" }),
    selected: onSelect.mock.calls,
  }).toEqual({ placeholder: ":gone_parrot:", text: "", othersDeleted: null, selected: [[":gone_parrot:"]] })
})

const SIGNED_IN = { user: { id: "workos_1" } } as unknown as ContextType<typeof AuthContext>

function SettingsWrapper({ children }: { children: ReactNode }) {
  return (
    <AuthContext.Provider value={SIGNED_IN}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <SettingsProvider>
          <VirtuosoWrapper>{children}</VirtuosoWrapper>
        </SettingsProvider>
      </MemoryRouter>
    </AuthContext.Provider>
  )
}

async function viewerCanAdd(canAdd: boolean) {
  const viewer = {
    id: "usr_1",
    workspaceId: "ws_1",
    workosUserId: "workos_1",
    role: canAdd ? "member" : "guest",
  } as Parameters<typeof seedWorkspaceCache>[1]["users"][number]
  await workspaceUsersTable().put(viewer)
  seedWorkspaceCache("ws_1", {
    workspace: { id: "ws_1" } as Parameters<typeof seedWorkspaceCache>[1]["workspace"],
    users: [viewer],
    streams: [],
    memberships: [],
    dmPeers: [],
    personas: [],
    bots: [],
  })
}

function renderOpenPicker(props: { builtInOnly?: boolean } = {}) {
  render(
    <ReactionEmojiPicker
      workspaceId="ws_1"
      onSelect={() => undefined}
      open
      onOpenChange={() => undefined}
      {...props}
    />,
    {
      wrapper: SettingsWrapper,
    }
  )
}

it("offers a guest no link to add emoji", async () => {
  await viewerCanAdd(false)
  renderOpenPicker()
  await screen.findByRole("option", { name: ":tada:" })
  expect(screen.queryByRole("link", { name: "Add emoji" })).toBeNull()
})

function native(shortcode: string, group: string, order: number): EmojiEntry {
  return { shortcode, emoji: shortcode, type: "native", group, order, aliases: [shortcode], keywords: [] }
}

function useEmojis(emojis: EmojiEntry[], emojiWeights: Record<string, number> = {}) {
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({ emojis, emojiWeights })) as never)
}

function renderPicker(props: { builtInOnly?: boolean } = {}) {
  render(
    <ReactionEmojiPicker
      workspaceId="ws_1"
      onSelect={() => undefined}
      open
      onOpenChange={() => undefined}
      {...props}
    />,
    {
      wrapper: VirtuosoWrapper,
    }
  )
}

function categoryTabs() {
  const tabs = screen.getByRole("group", { name: "Emoji categories" }).querySelectorAll("button")
  return [...tabs].map((tab) => ({
    name: tab.getAttribute("aria-label"),
    current: tab.getAttribute("aria-current") === "true",
    disabled: tab.disabled,
  }))
}

function selectedShortcode() {
  return screen.getAllByRole("option", { selected: true }).map((option) => option.getAttribute("aria-label"))
}

it("lists recently used first and custom emoji last, each under its header with a category tab", async () => {
  useEmojis([TADA, PARROT], { tada: 3 })
  renderPicker()
  await screen.findAllByRole("option", { name: ":tada:" })
  expect({
    headers: ["Recently used", "Activities", "Custom"].map((label) => screen.queryByText(label) !== null),
    tabs: categoryTabs(),
  }).toEqual({
    headers: [true, true, true],
    tabs: [
      { name: "Recently used", current: true, disabled: false },
      { name: "Activities", current: false, disabled: false },
      { name: "Custom", current: false, disabled: false },
    ],
  })
})

it("leaves out the custom tab when the workspace has no custom emoji or the picker is built-in only", async () => {
  useEmojis([TADA])
  renderPicker()
  await screen.findByRole("option", { name: ":tada:" })
  const withoutCustomEmoji = categoryTabs().map((tab) => tab.name)
  cleanup()
  useEmojis([TADA, PARROT])
  renderPicker({ builtInOnly: true })
  await screen.findByRole("option", { name: ":tada:" })
  expect({ withoutCustomEmoji, builtInOnly: categoryTabs().map((tab) => tab.name) }).toEqual({
    withoutCustomEmoji: ["Activities"],
    builtInOnly: ["Activities"],
  })
})

it("jumps to a section from its tab, marking it current and selecting its first emoji", async () => {
  useEmojis([TADA, PARROT])
  renderPicker()
  await screen.findByRole("option", { name: ":tada:" })
  fireEvent.click(screen.getByRole("button", { name: "Custom" }))
  expect({ tabs: categoryTabs().map((tab) => tab.current), selected: selectedShortcode() }).toEqual({
    tabs: [false, true],
    selected: [":party_parrot:"],
  })
})

it("collapses into one flat result list while searching, with the category bar disabled", async () => {
  useEmojis([TADA, PARROT])
  renderPicker()
  fireEvent.change(await screen.findByPlaceholderText("Search emoji..."), { target: { value: "parrot" } })
  const options = await screen.findAllByRole("option")
  expect({
    options: options.map((option) => option.getAttribute("aria-label")),
    headers: screen.queryByText("Custom"),
    tabs: categoryTabs().map((tab) => tab.disabled),
  }).toEqual({ options: [":party_parrot:"], headers: null, tabs: [true, true] })
})

it("keeps the column when arrowing up and down across sections, clamped to shorter rows", async () => {
  const smileys = Array.from({ length: 10 }, (_, i) => native(`smiley_${i}`, "smileys", i))
  const animals = Array.from({ length: 3 }, (_, i) => native(`animal_${i}`, "animals", i))
  useEmojis([...smileys, ...animals])
  renderPicker()
  const input = await screen.findByPlaceholderText("Search emoji...")
  const press = (key: string) => {
    fireEvent.keyDown(input, { key })
    return selectedShortcode()[0]
  }
  for (let i = 0; i < 5; i++) press("ArrowRight")
  expect([press("ArrowDown"), press("ArrowDown"), press("ArrowUp"), press("ArrowUp")]).toEqual([
    ":smiley_9:",
    ":animal_1:",
    ":smiley_9:",
    ":smiley_1:",
  ])
})
