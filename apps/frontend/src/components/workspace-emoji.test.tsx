import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import type { EmojiEntry } from "@threahq/types"
import { EmojiGlyph, EmojiText, WorkspaceEmoji } from "./workspace-emoji"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { MarkdownContent } from "@/components/ui/markdown-content"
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

    render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":thumbsup:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("👍")).toBeInTheDocument()
  })

  it("should render emoji without colons in shortcode", () => {
    mockMetadata = makeMetadata([
      { shortcode: "fire", emoji: "🔥", type: "native", group: "smileys", order: 0, aliases: ["fire"] },
    ])

    render(<WorkspaceEmoji workspaceId={workspaceId} shortcode="fire" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("🔥")).toBeInTheDocument()
  })

  it("should render shortcode when emoji not found", () => {
    mockMetadata = makeMetadata([])

    render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":unknown:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText(":unknown:")).toBeInTheDocument()
  })

  it("should render fallback when emoji not found and fallback provided", () => {
    mockMetadata = makeMetadata([])

    render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":unknown:" fallback="❓" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("❓")).toBeInTheDocument()
  })

  it("should render thread emoji correctly", () => {
    mockMetadata = makeMetadata([
      { shortcode: "thread", emoji: "🧵", type: "native", group: "objects", order: 0, aliases: ["thread"] },
    ])

    render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":thread:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("🧵")).toBeInTheDocument()
  })

  it("renders a custom emoji as its image", () => {
    mockMetadata = makeMetadata([PARTY_PARROT])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":party_parrot:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(describeImages(container)).toEqual([{ src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" }])
  })

  it("renders a deleted custom emoji as its :name: text", () => {
    mockMetadata = makeMetadata([])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} shortcode=":party_parrot:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect({ text: container.textContent, images: describeImages(container) }).toEqual({
      text: ":party_parrot:",
      images: [],
    })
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

function describeImages(container: HTMLElement) {
  return Array.from(container.querySelectorAll("img")).map((img) => ({
    src: img.getAttribute("src"),
    alt: img.getAttribute("alt"),
  }))
}

describe("EmojiGlyph", () => {
  it("draws a custom entry as an image and a built-in as its character", () => {
    const { container } = render(
      <>
        <EmojiGlyph entry={PARTY_PARROT} />
        <EmojiGlyph entry={SMILE} />
      </>
    )
    expect({ text: container.textContent, images: describeImages(container) }).toEqual({
      text: "😄",
      images: [{ src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" }],
    })
  })
})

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
    expect({ html: out.innerHTML.replace(/<img[^>]*>/g, "[img]"), images: describeImages(out) }).toEqual({
      html: "hi [img] x ok :smile: [img]!",
      images: [
        { src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" },
        { src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" },
      ],
    })
  })

  it("keeps an unknown or deleted token as text", () => {
    expect(renderText("x :party_parrot:", [SMILE]).innerHTML).toBe("x :party_parrot:")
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
    expect(describeImages(renderMarkdown([PARTY_PARROT]))).toEqual([
      { src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" },
    ])
  })

  it("keeps the :name: text when the emoji is absent", () => {
    const container = renderMarkdown([])
    expect({ text: container.textContent, images: describeImages(container) }).toEqual({
      text: "hello :party_parrot:",
      images: [],
    })
  })
})
