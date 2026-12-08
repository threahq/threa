import { describe, expect, it, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { LinkPreviewCard } from "./link-preview-card"
import type { LinkPreviewSummary } from "@threahq/types"

function makeGitHubPreview(overrides: Partial<LinkPreviewSummary> = {}): LinkPreviewSummary {
  return {
    id: "preview_1",
    url: "https://github.com/octocat/hello-world",
    title: null,
    description: null,
    imageUrl: null,
    faviconUrl: "https://github.com/favicon.ico",
    siteName: "GitHub",
    contentType: "website",
    previewType: null,
    previewData: null,
    position: 0,
    ...overrides,
  }
}

describe("LinkPreviewCard", () => {
  it("should show a linked fallback without an empty body when generic metadata is missing", () => {
    const preview = makeGitHubPreview({
      url: "https://x.com/someone/status/1234567890",
      title: null,
      description: null,
      imageUrl: null,
      faviconUrl: null,
      siteName: null,
      previewType: null,
      previewData: null,
    })

    render(<LinkPreviewCard preview={preview} />)

    expect(screen.getByRole("link", { name: "x.com/someone/status/1234567890" })).toHaveAttribute("href", preview.url)
    const toggle = screen.getByRole("button", { name: /Collapse preview/ })
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeEmptyDOMElement()
  })

  it("should expand from its compact collapsed title button and link its expanded title", () => {
    const toggle = vi.fn()
    const preview = makeGitHubPreview({ title: "Read this", contentType: "pdf" })
    const { rerender } = render(<LinkPreviewCard preview={preview} isCollapsed onToggleCollapse={toggle} />)
    const button = screen.getByRole("button", { name: "Expand preview: Read this" })
    expect({
      title: button.textContent,
      expanded: button.getAttribute("aria-expanded"),
      controlled: document.getElementById(button.getAttribute("aria-controls")!)?.hidden,
    }).toEqual({ title: "Read this", expanded: "false", controlled: true })
    fireEvent.click(button)
    expect(toggle).toHaveBeenCalledWith(preview.id)
    rerender(<LinkPreviewCard preview={preview} onToggleCollapse={toggle} />)
    expect(screen.getByRole("link", { name: "Read this" })).toHaveAttribute("href", preview.url)
    expect(screen.getByText("· PDF")).toBeInTheDocument()
    const collapse = screen.getByRole("button", { name: "Collapse preview: Read this" })
    expect(collapse).toHaveAttribute("aria-expanded", "true")
    toggle.mockClear()
    fireEvent.click(collapse)
    expect(toggle).toHaveBeenCalledWith(preview.id)
  })

  it("keeps the thumbnail box footprint when the image fails to load (INV-21)", () => {
    // Unmounting the 72px box on img error shrank every stale-og-image card a
    // beat after first paint — the whole-timeline bounce on reloading any
    // card-heavy stream (staging's dead lucide-icons og images, CI's flaky
    // github og fetches). The box must survive the error; only its content
    // swaps to a quiet placeholder.
    const preview = makeGitHubPreview({
      url: "https://github.com/lucide-icons/lucide/issues",
      title: "Issues · lucide-icons/lucide",
      description: "Beautiful & consistent icon toolkit.",
      imageUrl: "https://opengraph.githubassets.com/dead/lucide-icons/lucide",
    })

    const { container } = render(<LinkPreviewCard preview={preview} />)

    const box = () => container.querySelector(".h-\\[4\\.5rem\\].w-28")
    expect(box()).not.toBeNull()
    const img = container.querySelector("img[src='https://opengraph.githubassets.com/dead/lucide-icons/lucide']")
    expect(img).not.toBeNull()

    fireEvent.error(img!)

    expect(box()).not.toBeNull()
    expect(box()!.querySelector("img")).toBeNull()
  })

  it("renders a README's HTML as sanitized markup instead of tag soup", () => {
    const markdownContent = [
      "# json-render",
      "",
      "<!-- badges -->",
      '<p align="center">',
      '  <a href="https://www.npmjs.com/package/@json-render/core"><img alt="npm version: @json-render/core" src="https://img.shields.io/npm/v/core.svg" height="28"></a>',
      "</p>",
      "",
      "<details><summary>Install</summary>",
      "",
      "Run `npm install`.",
      "",
      "</details>",
    ].join("\n")
    const preview = makeGitHubPreview({
      url: "https://github.com/vercel-labs/json-render",
      title: "README.md",
      previewType: "github_file",
      previewData: {
        type: "github_file",
        url: "https://github.com/vercel-labs/json-render",
        fetchedAt: "2026-09-23T10:00:00.000Z",
        repository: { owner: "vercel-labs", name: "json-render", fullName: "vercel-labs/json-render", private: false },
        data: {
          path: "README.md",
          language: "Markdown",
          ref: "main",
          renderMode: "markdown",
          markdownContent,
          startLine: 1,
          endLine: 14,
          truncated: true,
          lines: [],
        },
      },
    })

    const { container } = render(
      <MemoryRouter>
        <LinkPreviewCard preview={preview} />
      </MemoryRouter>
    )
    const readme = container.querySelector(".markdown-content")!

    expect({
      rawTags: /<\/?(p|a|img|details)\b|<!--/.test(readme.textContent ?? ""),
      badge: screen.getByRole("link", { name: "npm version: @json-render/core" }).getAttribute("href"),
      nestedLinks: readme.querySelectorAll(":scope a a").length,
      summary: readme.querySelector("details summary")?.textContent,
    }).toEqual({
      rawTags: false,
      badge: "https://www.npmjs.com/package/@json-render/core",
      nestedLinks: 0,
      summary: "Install",
    })
  })

  it("renders GitHub PR preview with state badge and diff stats", () => {
    const preview = makeGitHubPreview({
      url: "https://github.com/octocat/hello-world/pull/42",
      title: "Add feature",
      previewType: "github_pr",
      previewData: {
        type: "github_pr",
        url: "https://github.com/octocat/hello-world/pull/42",
        fetchedAt: "2026-04-08T10:00:00.000Z",
        repository: { owner: "octocat", name: "hello-world", fullName: "octocat/hello-world", private: false },
        data: {
          title: "Add feature",
          number: 42,
          state: "open",
          author: { login: "octocat", avatarUrl: null },
          baseBranch: "main",
          headBranch: "feature-branch",
          additions: 120,
          deletions: 30,
          reviewStatusSummary: { approvals: 1, changesRequested: 0, comments: 2, pendingReviewers: 0 },
          createdAt: "2026-04-01T10:00:00.000Z",
          updatedAt: "2026-04-08T10:00:00.000Z",
        },
      },
    })

    render(<LinkPreviewCard preview={preview} />)

    expect(screen.getByText(/Add feature/)).toBeInTheDocument()
    expect(screen.getByText("#42")).toBeInTheDocument()
    expect(screen.getByText("Open")).toBeInTheDocument()
    expect(screen.getByText("+120")).toBeInTheDocument()
    expect(screen.getByText("-30")).toBeInTheDocument()
    expect(screen.getByText("1 approved")).toBeInTheDocument()
    expect(screen.getByText(/octocat\/hello-world/)).toBeInTheDocument()
  })

  it("renders HTML in a GitHub comment body instead of printing its tags", () => {
    const preview = makeGitHubPreview({
      url: "https://github.com/octocat/hello-world/issues/7#issuecomment-123",
      title: "Comment on #7",
      previewType: "github_comment",
      previewData: {
        type: "github_comment",
        url: "https://github.com/octocat/hello-world/issues/7#issuecomment-123",
        fetchedAt: "2026-04-08T10:00:00.000Z",
        repository: { owner: "octocat", name: "hello-world", fullName: "octocat/hello-world", private: false },
        data: {
          body: "<!-- template -->First line<br>Second line\n\n<details><summary>Stack trace</summary>\n\nat foo",
          truncated: true,
          author: { login: "reviewer", avatarUrl: null },
          createdAt: "2026-04-08T10:00:00.000Z",
          parent: { kind: "issue", title: "Bug report", number: 7 },
        },
      },
    })

    const { container } = render(<LinkPreviewCard preview={preview} />)
    const body = container.querySelector(".markdown-content")!

    expect({
      text: body.textContent?.includes("<"),
      br: body.querySelectorAll("br").length,
      summary: body.querySelector("details summary")?.textContent,
    }).toEqual({ text: false, br: 1, summary: "Stack trace" })
  })

  function makeVideoPreview(overrides: Partial<LinkPreviewSummary> = {}): LinkPreviewSummary {
    return makeGitHubPreview({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      contentType: "video",
      title: "Never Gonna Give You Up",
      siteName: "YouTube",
      imageUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      previewType: "video",
      previewData: {
        type: "video",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        provider: "youtube",
        videoId: "dQw4w9WgXcQ",
        embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
        posterUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        aspectRatio: 16 / 9,
        title: "Never Gonna Give You Up",
        authorName: "Rick Astley",
        fetchedAt: "2026-07-01T00:00:00.000Z",
      },
      ...overrides,
    })
  }

  it("renders a video preview as a click-to-play facade with no iframe mounted", () => {
    render(<LinkPreviewCard preview={makeVideoPreview()} onToggleCollapse={() => {}} />)

    expect(screen.getByText("YouTube")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Play video: Never Gonna Give You Up/i })).toBeInTheDocument()
    // The third-party iframe must not load until the user clicks play.
    expect(screen.queryByTitle("Never Gonna Give You Up")).not.toBeInTheDocument()
  })

  it("mounts the embed iframe with the trusted playback src after clicking play", () => {
    render(<LinkPreviewCard preview={makeVideoPreview()} onToggleCollapse={() => {}} />)

    fireEvent.click(screen.getByRole("button", { name: /Play video/i }))

    const iframe = screen.getByTitle("Never Gonna Give You Up") as HTMLIFrameElement
    expect(iframe.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1")
  })
})
