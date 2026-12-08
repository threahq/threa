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

// The live IDB table outranks the seeded cache once a subscription has read it, so the viewer lives in both.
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
