import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { LinkPreviewProvider } from "./link-preview-context"
import { linkFaviconUrl } from "@/api/link-previews"
import { resetLinkFaviconsForTests } from "@/lib/link-favicons"
import { db } from "@/db"
import * as workspaceStore from "@/stores/workspace-store"
import * as currentUserModule from "@/hooks/use-current-workspace-user-id"

let faviconRequests: HTMLImageElement[] = []

function settleFavicon(src: string, outcome: "load" | "error") {
  const image = faviconRequests.find((request) => request.getAttribute("src") === src)!
  act(() => {
    image.dispatchEvent(new Event(outcome))
  })
}

function renderMarkdown(content: string, context: "message" | "encrypted message" | "elsewhere" = "message") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const markdown = <MarkdownContent content={content} />
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_here"]}>
        <Routes>
          <Route
            path="/w/:workspaceId/s/:streamId"
            element={
              context === "elsewhere" ? (
                markdown
              ) : (
                <LinkPreviewProvider siteIcons={context === "message"}>{markdown}</LinkPreviewProvider>
              )
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function describeLink(anchor: HTMLAnchorElement) {
  const slot = anchor.querySelector('[aria-hidden="true"]')
  const markClass = slot?.querySelector(".external-link-mark")?.getAttribute("class")
  return {
    href: anchor.getAttribute("href"),
    target: anchor.getAttribute("target"),
    text: anchor.textContent,
    icon: markClass?.match(/external-link-icon-(github|linear|globe)/)?.[1] ?? null,
    img: slot?.querySelector("img")?.getAttribute("src") ?? null,
  }
}

function links() {
  return Array.from(document.querySelectorAll("a")).map(describeLink)
}

describe("MarkdownContent external links", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    resetLinkFaviconsForTests()
    faviconRequests = []
    // jsdom never loads images, so each test settles the favicon requests itself.
    vi.stubGlobal("Image", function () {
      const image = document.createElement("img")
      faviconRequests.push(image)
      return image
    })
    vi.spyOn(currentUserModule, "useCurrentWorkspaceUserId").mockReturnValue("user_viewer")
    vi.spyOn(workspaceStore, "useWorkspaceStreams").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceUsers").mockReturnValue([])
    vi.spyOn(workspaceStore, "useWorkspaceDmPeers").mockReturnValue([])
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await db.events.clear()
  })

  it("should render the compact label and provider mark when a bare GitHub PR url is posted", () => {
    renderMarkdown("https://github.com/threahq/threa/pull/2977")

    expect(links()).toEqual([
      {
        href: "https://github.com/threahq/threa/pull/2977",
        target: "_blank",
        text: "threahq/threa#2977",
        icon: "github",
        img: null,
      },
    ])
  })

  it("should keep the label and draw each host's favicon, the globe once the host has none", () => {
    renderMarkdown("Read [the docs](https://docs.example.com/a) and [other](https://other.example.com/b).")
    const before = links().map((link) => link.img)

    settleFavicon(linkFaviconUrl("ws_1", "docs.example.com"), "load")
    settleFavicon(linkFaviconUrl("ws_1", "other.example.com"), "error")

    expect({ before, after: links() }).toEqual({
      before: [linkFaviconUrl("ws_1", "docs.example.com"), linkFaviconUrl("ws_1", "other.example.com")],
      after: [
        {
          href: "https://docs.example.com/a",
          target: "_blank",
          text: "the docs",
          icon: null,
          img: linkFaviconUrl("ws_1", "docs.example.com"),
        },
        { href: "https://other.example.com/b", target: "_blank", text: "other", icon: "globe", img: null },
      ],
    })
  })

  it("should leave the link as it was when the markdown is not a message's", () => {
    renderMarkdown("https://github.com/threahq/threa/pull/2977", "elsewhere")

    const anchor = document.querySelector("a")!
    expect({ ...describeLink(anchor), underlined: anchor.classList.contains("underline") }).toEqual({
      href: "https://github.com/threahq/threa/pull/2977",
      target: "_blank",
      text: "https://github.com/threahq/threa/pull/2977",
      icon: null,
      img: null,
      underlined: true,
    })
  })

  it("should draw the globe without asking the server when the message is end-to-end encrypted", () => {
    renderMarkdown("Read [the docs](https://docs.example.com/a).", "encrypted message")

    expect({ requested: faviconRequests.length, icons: links().map((link) => link.icon) }).toEqual({
      requested: 0,
      icons: ["globe"],
    })
  })

  it("should render the Linear mark when a Linear link is labelled", () => {
    renderMarkdown("[ticket](https://linear.app/threa/issue/THR-51/link-decoration)")

    expect(links()).toEqual([
      {
        href: "https://linear.app/threa/issue/THR-51/link-decoration",
        target: "_blank",
        text: "ticket",
        icon: "linear",
        img: null,
      },
    ])
  })
})
