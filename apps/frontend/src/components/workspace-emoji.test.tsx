import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import type { EmojiEntry } from "@threahq/types"
import { EmojiText, WorkspaceEmoji } from "./workspace-emoji"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { setEmojiSheetStatusForTests } from "@/lib/emoji-sheets"
// eslint-disable-next-line no-restricted-imports -- test file needs DB type for mock data
import type { CachedWorkspaceMetadata } from "@/db"
import * as workspaceStoreModule from "@/stores/workspace-store"

let mockMetadata: CachedWorkspaceMetadata | undefined

function createTestWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }
}

function makeMetadata(
  emojis: CachedWorkspaceMetadata["emojis"],
  emojiWeights: Record<string, number> = {}
): CachedWorkspaceMetadata {
  return { id: "ws_123", workspaceId: "ws_123", emojis, emojiWeights, commands: [], _cachedAt: Date.now() }
}

describe("WorkspaceEmoji", () => {
  const workspaceId = "ws_123"
  let queryClient: QueryClient

  beforeEach(() => {
    vi.restoreAllMocks()
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mockMetadata = undefined
    vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockImplementation(() => mockMetadata)
  })

  it("should render emoji for known shortcode", () => {
    mockMetadata = makeMetadata([
      { shortcode: "thumbsup", emoji: "👍", type: "native", group: "people", order: 0, aliases: ["thumbsup", "+1"] },
    ])

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji=":thumbsup:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByRole("img", { name: "👍" })).toBeInTheDocument()
  })

  it("should render a stored unicode glyph as itself", () => {
    mockMetadata = makeMetadata([])

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji="🔥" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByRole("img", { name: "🔥" })).toBeInTheDocument()
  })

  it("renders a custom emoji as its image", () => {
    mockMetadata = makeMetadata([PARTY_PARROT])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} emoji=":party_parrot:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(describeEmoji(container)).toEqual([{ name: ":party_parrot:", src: PARTY_PARROT.imageUrl }])
  })

  it("should draw a placeholder named by its :name: when the custom emoji was deleted", () => {
    mockMetadata = makeMetadata([])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} emoji="party_parrot" />, {
      wrapper: createTestWrapper(queryClient),
    })
    const placeholder = screen.getByRole("img", { name: ":party_parrot:" })
    expect({
      text: container.textContent,
      emoji: describeEmoji(container),
      title: placeholder.getAttribute("title"),
    }).toEqual({ text: "", emoji: [{ name: ":party_parrot:" }], title: ":party_parrot:" })
  })
})

const PARTY_PARROT: EmojiEntry & { imageUrl: string } = {
  shortcode: "party_parrot",
  emoji: ":party_parrot:",
  type: "custom",
  group: "custom",
  order: 0,
  aliases: ["party_parrot"],
  keywords: [],
  id: "custom_emoji_test1",
  imageUrl: "/api/workspaces/ws_123/emojis/custom/custom_emoji_test1.webp",
}
const SMILE: EmojiEntry = {
  shortcode: "smile",
  emoji: "😄",
  type: "native",
  group: "smileys",
  order: 0,
  aliases: ["smile"],
}

/** Every drawn emoji by its accessible name, with the image a custom emoji loads. */
function describeEmoji(container: HTMLElement) {
  return within(container)
    .queryAllByRole("img")
    .map((element) => {
      const name = element.getAttribute("aria-label") ?? element.getAttribute("alt")
      const src = element.getAttribute("src")
      return src ? { name, src } : { name }
    })
}

describe("EmojiText", () => {
  function renderText(text: string, emojis: EmojiEntry[] = [PARTY_PARROT, SMILE]) {
    return render(
      <EmojiProvider emojis={emojis}>
        <span data-testid="out">
          <EmojiText>{text}</EmojiText>
        </span>
      </EmojiProvider>
    ).getByTestId("out")
  }

  it("replaces every custom token, leaving built-in shortcodes, bare words and surrounding text alone", () => {
    const out = renderText("hi :party_parrot: x ok :smile: :party_parrot:!")
    expect({ text: out.textContent, emoji: describeEmoji(out) }).toEqual({
      text: "hi  x ok :smile: !",
      emoji: [
        { name: ":party_parrot:", src: PARTY_PARROT.imageUrl },
        { name: ":party_parrot:", src: PARTY_PARROT.imageUrl },
      ],
    })
  })

  it("keeps an unknown or deleted token as text", () => {
    expect(renderText("x :party_parrot:", [SMILE]).innerHTML).toBe("x :party_parrot:")
  })
})

describe("standard emoji", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockImplementation(() => makeMetadata([SMILE]))
  })

  function renderInWorkspace(node: ReactNode) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <EmojiProvider emojis={[PARTY_PARROT, SMILE]}>
          <span data-testid="out">{node}</span>
        </EmojiProvider>
      </QueryClientProvider>
    ).getByTestId("out")
  }

  it("should draw raw toned, flag, keycap and selector-less emoji but keep digits as text when they share a line", () => {
    const out = renderInWorkspace(<EmojiText>{"ok 👍🏽 🇸🇪 ❤ © 2026 #️⃣ :party_parrot:"}</EmojiText>)
    expect({ text: out.textContent, emoji: describeEmoji(out) }).toEqual({
      text: "ok     2026  ",
      emoji: [
        { name: "👍🏽" },
        { name: "🇸🇪" },
        { name: "❤" },
        { name: "©" },
        { name: "#️⃣" },
        { name: ":party_parrot:", src: PARTY_PARROT.imageUrl },
      ],
    })
  })

  it("should draw the characters as text, custom images kept, once the sheets fail", () => {
    const out = renderInWorkspace(<EmojiText>{"hi 👍🏽 :party_parrot:"}</EmojiText>)
    act(() => setEmojiSheetStatusForTests("failed"))
    expect({ text: out.textContent, emoji: describeEmoji(out) }).toEqual({
      text: "hi 👍🏽 ",
      emoji: [{ name: ":party_parrot:", src: PARTY_PARROT.imageUrl }],
    })
  })
})

describe("message markdown", () => {
  function renderMarkdown(emojis: EmojiEntry[]) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <EmojiProvider emojis={emojis}>
            <MarkdownContent content="hello :party_parrot:" />
          </EmojiProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ).container
  }

  it("draws a custom emoji as its image", () => {
    expect(describeEmoji(renderMarkdown([PARTY_PARROT]))).toEqual([
      { name: ":party_parrot:", src: PARTY_PARROT.imageUrl },
    ])
  })
})
