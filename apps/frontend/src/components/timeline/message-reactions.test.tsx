import { spyOnExport } from "@/test/spy"
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import * as hooksModule from "@/hooks"
import * as workspaceEmojiModule from "@/hooks/use-workspace-emoji"
import * as reactionPickerModule from "./reaction-emoji-picker"
import * as allReactionsPopoverModule from "./all-reactions-popover"
import * as reactionDetailsModule from "./reaction-details"
import { MessageReactions } from "./message-reactions"
import type { EmojiEntry } from "@threahq/types"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { getWorkspaceEmojiIndexes } from "@/stores/actor-lookup"

const mockToggleReactionKey = vi.fn()
const mockToggleByEmoji = vi.fn()

beforeEach(() => {
  vi.restoreAllMocks()
  mockToggleReactionKey.mockReset()
  mockToggleByEmoji.mockReset()
  vi.spyOn(hooksModule, "useMessageReactions").mockReturnValue({
    toggleReaction: vi.fn(),
    toggleReactionKey: mockToggleReactionKey,
    toggleByEmoji: mockToggleByEmoji,
  } as unknown as ReturnType<typeof hooksModule.useMessageReactions>)
  vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
    getEmoji: (s: string) => ({ shortcode: s, emoji: s, type: "native", group: "", order: 0, aliases: [] }),
  } as unknown as ReturnType<typeof workspaceEmojiModule.useWorkspaceEmoji>)
  // Pickers/popovers use portals + Radix; render their triggers only so we can
  // assert on the structural chrome (pills, overflow button).
  spyOnExport(reactionPickerModule, "ReactionEmojiPicker").mockReturnValue((({
    trigger,
  }: {
    trigger: React.ReactNode
  }) => <>{trigger}</>) as unknown as typeof reactionPickerModule.ReactionEmojiPicker)
  vi.spyOn(allReactionsPopoverModule, "AllReactionsPopover").mockImplementation((({
    children,
  }: {
    children: React.ReactNode
  }) => <>{children}</>) as unknown as typeof allReactionsPopoverModule.AllReactionsPopover)
  vi.spyOn(reactionDetailsModule, "ReactionPillDetails").mockImplementation((({
    children,
  }: {
    children: React.ReactNode
  }) => <>{children}</>) as unknown as typeof reactionDetailsModule.ReactionPillDetails)
})

describe("MessageReactions", () => {
  it("renders a pill per unique shortcode with the correct count", () => {
    render(
      <MessageReactions
        reactions={{ ":tada:": ["user_a", "user_b"], ":fire:": ["user_c"] }}
        workspaceId="ws_1"
        messageId="msg_1"
        currentUserId="user_me"
      />
    )
    // Counts are rendered in <span className="tabular-nums">; query by text.
    expect(screen.getByText("2")).toBeInTheDocument()
    expect(screen.getByText("1")).toBeInTheDocument()
  })

  it("marks a pill as 'you reacted' (gold) when the current user is in the reactors list", () => {
    const { container } = render(
      <MessageReactions
        reactions={{ ":tada:": ["user_me", "user_a"] }}
        workspaceId="ws_1"
        messageId="msg_1"
        currentUserId="user_me"
      />
    )
    const reactedPill = container.querySelector("button.border-primary\\/50")
    expect(reactedPill).not.toBeNull()
  })

  it("renders a +N overflow button when more than 5 distinct reactions exist", () => {
    const many: Record<string, string[]> = {}
    for (let i = 0; i < 8; i++) many[`:emoji_${i}:`] = [`user_${i}`]
    render(<MessageReactions reactions={many} workspaceId="ws_1" messageId="msg_1" currentUserId={null} />)
    expect(screen.getByText("+3")).toBeInTheDocument()
  })
})

describe("MessageReactions motion", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  })

  afterEach(() => {
    // A spy taken while the clock is faked holds the fake as its original;
    // restoring it after the clock is gone would put the fake back.
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function rowMotion(container: HTMLElement) {
    if (container.querySelector(".pop-in-grow")) return "growing"
    if (container.querySelector(".pop-out")) return "leaving"
    return null
  }

  function motion(container: HTMLElement) {
    return {
      row: rowMotion(container),
      pills: [...container.querySelectorAll(".pop-in-x")].map(
        (pill) =>
          `${pill.textContent}${pill.classList.contains("pop-in-grow-x") ? " growing" : ""}${pill.classList.contains("pop-out-x") ? " leaving" : ""}`
      ),
    }
  }

  function mount(reactions: Record<string, string[]>) {
    const view = render(
      <MessageReactions reactions={reactions} workspaceId="ws_1" messageId="msg_1" currentUserId={null} />
    )
    return {
      ...view,
      update: (next: Record<string, string[]>) =>
        view.rerender(<MessageReactions reactions={next} workspaceId="ws_1" messageId="msg_1" currentUserId={null} />),
    }
  }

  it("should grow only the new pill in when a reaction joins a showing row", () => {
    const { container, update } = mount({ ":tada:": ["user_a"] })
    update({ ":tada:": ["user_a"], ":fire:": ["user_b"] })
    expect(motion(container)).toEqual({ row: null, pills: [":tada:1", ":fire:1 growing"] })
  })

  it("should shrink a removed pill out in its place, then drop it", () => {
    const { container, update } = mount({ ":tada:": ["user_a", "user_b"], ":fire:": ["user_c"], ":eyes:": ["user_d"] })
    update({ ":tada:": ["user_a", "user_b"], ":eyes:": ["user_d"] })
    expect(motion(container)).toEqual({ row: null, pills: [":tada:2", ":fire:1 leaving", ":eyes:1"] })
    act(() => vi.advanceTimersByTime(300))
    expect(motion(container)).toEqual({ row: null, pills: [":tada:2", ":eyes:1"] })
  })

  it("should grow a pill back in when it is re-added mid-shrink", () => {
    const { container, update } = mount({ ":tada:": ["user_a"], ":fire:": ["user_b"] })
    update({ ":tada:": ["user_a"] })
    act(() => vi.advanceTimersByTime(150))
    update({ ":tada:": ["user_a"], ":fire:": ["user_b"] })
    expect(motion(container)).toEqual({ row: null, pills: [":tada:1", ":fire:1 growing"] })
    act(() => vi.advanceTimersByTime(450))
    expect(motion(container)).toEqual({ row: null, pills: [":tada:1", ":fire:1"] })
  })
})

describe("MessageReactions custom emoji", () => {
  function renderPill(emojis: EmojiEntry[], reactors: string[] = ["user_a"]) {
    vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue(getWorkspaceEmojiIndexes("ws_1", emojis, {}))
    const { container } = render(
      <EmojiProvider emojis={emojis}>
        <MessageReactions
          reactions={{ ":party_parrot:": reactors }}
          workspaceId="ws_1"
          messageId="msg_1"
          currentUserId="user_me"
        />
      </EmojiProvider>
    )
    const pill = container.querySelector<HTMLButtonElement>("button.min-h-\\[26px\\]")!
    return {
      pill,
      images: Array.from(pill.querySelectorAll("img")).map((img) => img.getAttribute("src")),
      text: pill.textContent,
    }
  }

  it("should let the viewer remove their own deleted custom reaction", () => {
    const { pill } = renderPill([], ["user_me"])
    pill.click()
    expect({ disabled: pill.getAttribute("aria-disabled"), toggled: mockToggleReactionKey.mock.calls }).toEqual({
      disabled: null,
      toggled: [[":party_parrot:", { ":party_parrot:": ["user_me"] }, "user_me"]],
    })
  })
})
