import type { ReactNode } from "react"
import { it, expect, vi, beforeEach, afterEach } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { EmojiEntry } from "@threahq/types"
import { spyOnExport } from "@/test/spy"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import { VirtuosoMockContext } from "react-virtuoso"
import { ReactionEmojiPicker } from "./reaction-emoji-picker"
import { EmojiQuickBar } from "./emoji-quick-bar"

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

afterEach(() => {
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

it("leaves custom emoji out when built-in only", async () => {
  render(
    <ReactionEmojiPicker
      workspaceId="ws_1"
      onSelect={() => undefined}
      builtInOnly
      open
      onOpenChange={() => undefined}
    />,
    { wrapper: VirtuosoWrapper }
  )
  await screen.findByRole("option", { name: ":tada:" })
  expect(screen.queryByRole("option", { name: ":party_parrot:" })).toBeNull()
})

it("draws a custom emoji in the quick bar as its image", () => {
  const onReact = vi.fn()
  render(
    <EmojiQuickBar activeEmojis={[]} quickEmojis={[PARROT]} onReact={onReact} onOpenFullPicker={() => undefined} />
  )
  const button = screen.getByRole("button", { name: ":party_parrot:" })
  fireEvent.click(button)
  expect({ src: button.querySelector("img")?.getAttribute("src"), reacted: onReact.mock.calls }).toEqual({
    src: PARROT.imageUrl,
    reacted: [["party_parrot"]],
  })
})
