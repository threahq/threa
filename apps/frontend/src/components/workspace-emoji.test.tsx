import { describe, it, expect, beforeEach, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { getEmojiArtUrl, type EmojiEntry } from "@threahq/types"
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

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji=":thumbsup:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("👍")).toBeInTheDocument()
  })

  it("should render emoji without colons in shortcode", () => {
    mockMetadata = makeMetadata([
      { shortcode: "fire", emoji: "🔥", type: "native", group: "smileys", order: 0, aliases: ["fire"] },
    ])

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji="fire" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("🔥")).toBeInTheDocument()
  })

  it("should render a stored unicode glyph as itself", () => {
    mockMetadata = makeMetadata([])

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji="🔥" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("🔥")).toBeInTheDocument()
  })

  it("should render thread emoji correctly", () => {
    mockMetadata = makeMetadata([
      { shortcode: "thread", emoji: "🧵", type: "native", group: "objects", order: 0, aliases: ["thread"] },
    ])

    render(<WorkspaceEmoji workspaceId={workspaceId} emoji=":thread:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(screen.getByText("🧵")).toBeInTheDocument()
  })

  it("renders a custom emoji as its image", () => {
    mockMetadata = makeMetadata([PARTY_PARROT])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} emoji=":party_parrot:" />, {
      wrapper: createTestWrapper(queryClient),
    })
    expect(describeImages(container)).toEqual([{ src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" }])
  })

  it("should draw a placeholder named by its :name: when the custom emoji was deleted", () => {
    mockMetadata = makeMetadata([])

    const { container } = render(<WorkspaceEmoji workspaceId={workspaceId} emoji="party_parrot" />, {
      wrapper: createTestWrapper(queryClient),
    })
    const placeholder = screen.getByRole("img", { name: ":party_parrot:" })
    expect({
      text: container.textContent,
      images: describeImages(container),
      title: placeholder.getAttribute("title"),
    }).toEqual({ text: "", images: [], title: ":party_parrot:" })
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

describe("standard emoji images", () => {
  const workspaceId = "ws_123"

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockImplementation(() => makeMetadata([SMILE]))
  })

  function renderInWorkspace(node: ReactNode) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <EmojiProvider emojis={[PARTY_PARROT, SMILE]} workspaceId={workspaceId}>
          <span data-testid="out">{node}</span>
        </EmojiProvider>
      </QueryClientProvider>
    ).getByTestId("out")
  }

  it("should draw a table emoji as its Noto image when a workspace serves it", () => {
    const out = renderInWorkspace(
      <>
        <WorkspaceEmoji workspaceId={workspaceId} emoji=":smile:" />
        <EmojiGlyph entry={SMILE} />
      </>
    )
    expect({ text: out.textContent, images: describeImages(out) }).toEqual({
      text: "",
      images: [
        { src: getEmojiArtUrl(workspaceId, "😄"), alt: "😄" },
        { src: getEmojiArtUrl(workspaceId, "😄"), alt: "😄" },
      ],
    })
  })

  it("should image raw toned, flag and keycap emoji but keep ©, ™ and digits as text when they share a line", () => {
    const out = renderInWorkspace(<EmojiText>{"ok 👍🏽 🇸🇪 © 2026 ™ #️⃣ :party_parrot:"}</EmojiText>)
    const html = out.innerHTML.replace(/<span class="emoji-art"[^>]*>|<\/span>/g, "").replace(/<img[^>]*>/g, "[img]")
    expect({ html, images: describeImages(out) }).toEqual({
      html: "ok [img] [img] © 2026 ™ [img] [img]",
      images: [
        { src: getEmojiArtUrl(workspaceId, "👍🏽"), alt: "👍🏽" },
        { src: getEmojiArtUrl(workspaceId, "🇸🇪"), alt: "🇸🇪" },
        { src: getEmojiArtUrl(workspaceId, "#️⃣"), alt: "#️⃣" },
        { src: PARTY_PARROT.imageUrl, alt: ":party_parrot:" },
      ],
    })
  })

  it("should draw an emoji newer than the browser as its image", () => {
    const out = renderInWorkspace(<EmojiText>{"hi 🪋"}</EmojiText>)
    expect({ text: out.textContent, images: describeImages(out) }).toEqual({
      text: "hi ",
      images: [{ src: getEmojiArtUrl(workspaceId, "🪋"), alt: "🪋" }],
    })
  })

  it("should hold the device's character for the image's box until the image has loaded", () => {
    const out = renderInWorkspace(<EmojiGlyph entry={SMILE} />)
    const held = () => out.querySelector(".emoji-art")?.getAttribute("data-pending") ?? null
    const whileLoading = held()
    fireEvent.load(screen.getByRole("img", { name: "😄" }))
    expect({ whileLoading, loaded: held(), text: out.textContent }).toEqual({
      whileLoading: "😄",
      loaded: null,
      text: "",
    })
  })

  it("should show the character as text when the image fails to load", () => {
    const out = renderInWorkspace(<EmojiGlyph entry={SMILE} />)
    fireEvent.error(screen.getByRole("img", { name: "😄" }))
    expect({ text: out.textContent, images: describeImages(out) }).toEqual({ text: "😄", images: [] })
  })

  it("should draw the character as text when no workspace is known", () => {
    const out = render(
      <span data-testid="out">
        <EmojiText>{"hi 👍🏽"}</EmojiText>
      </span>
    ).getByTestId("out")
    expect({ text: out.textContent, images: describeImages(out) }).toEqual({ text: "hi 👍🏽", images: [] })
  })

  it("should image shortcodes and raw emoji in a message body when code keeps its text", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <EmojiProvider emojis={[SMILE]} workspaceId={workspaceId}>
            <MarkdownContent content={"hi :smile: 👋 `👍 :smile:`\n\n```\n🇸🇪\n```"} />
          </EmojiProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    expect({
      images: describeImages(container),
      code: Array.from(container.querySelectorAll("code"), (code) => code.textContent?.trim()),
    }).toEqual({
      images: [
        { src: getEmojiArtUrl(workspaceId, "😄"), alt: "😄" },
        { src: getEmojiArtUrl(workspaceId, "👋"), alt: "👋" },
      ],
      code: ["👍 :smile:", "🇸🇪"],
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
