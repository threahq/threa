import { describe, it, expect, vi } from "vitest"
import { render as rtlRender, screen, fireEvent, act, waitFor } from "@testing-library/react"
import type { ReactElement } from "react"
import { MemoryRouter } from "react-router-dom"
import { ATTACHMENT_PROCESSING_MAX_BYTES, StreamTypes } from "@threahq/types"
import { attachmentsApi } from "@/api"
import { MentionProvider, type MentionType } from "@/lib/markdown/mention-context"
import { ChannelLinkProvider } from "@/lib/markdown/channel-link-context"
import type { Mentionable } from "@/components/editor/triggers/types"
import { MediaGalleryProvider, useMediaGallery } from "@/contexts"
import { API_BASE } from "@/api/client"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import { LONG_PRESS_THRESHOLD_MS } from "@/hooks/use-long-press"
import { MarkdownContent, AttachmentProvider } from "./markdown-content"

// MarkdownLink intercepts same-origin links through useNavigate, which requires
// a Router context. Wrap every render with MemoryRouter so existing tests
// continue to exercise the real component tree. rerender is wrapped too so
// the memoization test stays a true rerender of the same root.
const render = (ui: ReactElement) => {
  const result = rtlRender(<MemoryRouter>{ui}</MemoryRouter>)
  return {
    ...result,
    rerender: (next: ReactElement) => result.rerender(<MemoryRouter>{next}</MemoryRouter>),
  }
}

describe("MarkdownContent", () => {
  describe("links", () => {
    it("should keep same-origin links in-app instead of opening a new tab", () => {
      const internalUrl = `${window.location.origin}/w/ws_1/s/stream_1?m=msg_1`
      render(<MarkdownContent content={`See [the message](${internalUrl})`} />)
      const link = screen.getByRole("link", { name: "the message" })
      expect(link).toHaveAttribute("href", internalUrl)
      expect(link).not.toHaveAttribute("target")
      expect(link).not.toHaveAttribute("rel")
    })
  })

  describe("mention/channel pointer links (INV-64)", () => {
    const MENTIONABLES: Mentionable[] = [
      { id: "usr_1", slug: "pierre", name: "Pierre", type: "user" },
      { id: "usr_me", slug: "self", name: "Me", type: "user", isCurrentUser: true },
      { id: "persona_1", slug: "ariadne", name: "Ariadne", type: "persona" },
      { id: "bot_own", slug: "my-bot", name: "My Bot", type: "bot" },
      { id: "bot_theirs", slug: "kris-bot", name: "Kris's Bot", type: "bot", mentionOnly: true },
    ]
    const STREAMS = [
      { id: "stream_1", type: StreamTypes.CHANNEL, slug: "general" },
      { id: "stream_2", type: StreamTypes.SCRATCHPAD, slug: null, displayName: "Pi remote control" },
    ]

    const renderPointer = (content: string, onMentionClick?: (slug: string, type: MentionType, id?: string) => void) =>
      render(
        <MentionProvider mentionables={MENTIONABLES} onMentionClick={onMentionClick}>
          <ChannelLinkProvider workspaceId="ws_1" streams={STREAMS}>
            <MarkdownContent content={content} />
          </ChannelLinkProvider>
        </MentionProvider>
      )

    it("renders a user mention pointer as a chip, not a broken link", () => {
      renderPointer("Hey [@pierre](user:usr_1)")
      expect(screen.getByText("@pierre")).toBeInTheDocument()
      expect(screen.queryByRole("link", { name: "@pierre" })).not.toBeInTheDocument()
    })

    it("renders an unknown/inaccessible channel id as plain text, not a dead link", () => {
      renderPointer("[#ghost](channel:stream_unknown)")
      expect(screen.getByText("#ghost")).toBeInTheDocument()
      expect(screen.queryByRole("link", { name: "#ghost" })).not.toBeInTheDocument()
    })

    it("relabels a renamed target from the id, not the slug frozen at authoring time", () => {
      renderPointer("See [#old-name](channel:stream_2)")
      expect(screen.getByRole("link", { name: "Pi remote control" })).toBeInTheDocument()
      expect(screen.queryByText("#old-name")).not.toBeInTheDocument()
    })

    it("navigates a user mention by the embedded id, not the slug", () => {
      const onMentionClick = vi.fn()
      renderPointer("[@pierre](user:usr_1)", onMentionClick)
      fireEvent.click(screen.getByText("@pierre"))
      expect(onMentionClick).toHaveBeenCalledWith("pierre", "user", "usr_1")
    })

    it("marks another user's personal bot mention as mention-only (won't invoke)", () => {
      renderPointer("[@kris-bot](bot:bot_theirs)")
      const chip = screen.getByText("@kris-bot")
      expect(chip).toHaveClass("decoration-dashed")
      expect(chip).toHaveAttribute("title", expect.stringContaining("only its owner can invoke"))
    })

    it("chips a bare slug only when it names someone in the roster", () => {
      renderPointer("Ping @pierre and @nobody in #general and #nowhere")
      expect(screen.getByText("@pierre")).toHaveClass("rounded")
      expect(screen.getByRole("link", { name: "#general" })).toHaveAttribute("href", "/w/ws_1/s/stream_1")
      expect(screen.queryByText("@nobody")).not.toBeInTheDocument()
      expect(screen.queryByText("#nowhere")).not.toBeInTheDocument()
      expect(screen.getByText(/@nobody in/)).toBeInTheDocument()
    })
  })

  describe("task lists (GFM)", () => {
    it("should render checkboxes as disabled (read-only)", () => {
      const content = "- [ ] Task"
      render(<MarkdownContent content={content} />)
      const checkbox = screen.getByRole("checkbox")
      expect(checkbox).toBeDisabled()
    })
  })

  describe("security", () => {
    it("should not render raw HTML", () => {
      render(<MarkdownContent content="<script>alert('xss')</script>" />)
      expect(document.querySelector("script")).not.toBeInTheDocument()
      // The text content should be visible but not executed
      expect(screen.queryByText(/alert/)).toBeInTheDocument()
    })

    it("renders a linked image as the link, never an anchor inside an anchor", () => {
      render(<MarkdownContent content="[![build status](https://img.example/badge.svg)](https://ci.example/runs)" />)
      const link = screen.getByRole("link", { name: "build status" })
      expect({ href: link.getAttribute("href"), nested: link.querySelector("a") }).toEqual({
        href: "https://ci.example/runs",
        nested: null,
      })
    })

    it("should escape HTML in inline content", () => {
      render(<MarkdownContent content="<div>test</div>" />)
      expect(document.querySelector("div.markdown-content div > div")).not.toBeInTheDocument()
    })
  })

  describe("embedded HTML (allowHtml)", () => {
    // What third-party HTML could use to run code, load remote content, restyle
    // the app, clobber globals, or pose as a Threa pointer. Tag and attribute
    // checks skip KaTeX output, which styles its own spans and draws with
    // svg/MathML; links are checked everywhere. The <kbd> marker proves the HTML
    // was parsed at all, so a payload escaped to text cannot pass vacuously.
    const exposure = (container: HTMLElement) => {
      const outsideKatex = (selector: string) =>
        [...container.querySelectorAll(selector)].filter((el) => !el.closest(".katex"))
      const all = outsideKatex("*")
      return {
        htmlRendered: container.querySelector("kbd") !== null,
        elements: outsideKatex(
          "script,iframe,frame,object,embed,form,video,audio,source,track,style,link,meta,base,svg,math,noscript,template"
        ).map((el) => el.tagName.toLowerCase()),
        handlers: all.flatMap((el) => el.getAttributeNames().filter((name) => name.startsWith("on"))),
        styled: outsideKatex("[style]").map((el) => el.tagName.toLowerCase()),
        remoteLoads: outsideKatex("[src],[srcset],[poster],[data],[action],[formaction],[background]").map((el) =>
          el.tagName.toLowerCase()
        ),
        unsafeHrefs: [...container.querySelectorAll("[href]")]
          .map((el) => el.getAttribute("href") ?? "")
          .filter((href) => !/^(https?:|mailto:|\/|#|$)/i.test(href)),
        katexLinks: [...container.querySelectorAll(".katex [href]")].map((el) => el.getAttribute("href")),
        unprefixedIds: outsideKatex("[id],[name]")
          .flatMap((el) => [el.getAttribute("id"), el.getAttribute("name")])
          .filter((value): value is string => value !== null && !value.startsWith("user-content-")),
      }
    }
    const safe = {
      htmlRendered: true,
      elements: [],
      handlers: [],
      styled: [],
      remoteLoads: [],
      unsafeHrefs: [],
      katexLinks: [],
      unprefixedIds: [],
    }

    it.each([
      ["script", "<script>alert(1)</script>"],
      ["script inside svg", "<svg><script>alert(1)</script></svg>"],
      ["img onerror", "<img src=x onerror=alert(1)>"],
      ["event handler attributes", '<div onclick="alert(1)" onmouseover="alert(1)">x</div>'],
      ["javascript: href", '<a href="javascript:alert(1)">x</a>'],
      ["entity-obfuscated javascript: href", '<a href="JaVaScRiPt&#58;alert(1)">x</a>'],
      ["tab-obfuscated javascript: href", '<a href="java&#9;script:alert(1)">x</a>'],
      ["markdown javascript: link", "[x](javascript:alert(1))"],
      ["vbscript: href", '<a href="vbscript:msgbox(1)">x</a>'],
      ["data: href", '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>'],
      ["embeds", '<iframe src="https://evil.example"></iframe><object data="https://evil.example/x"></object>'],
      [
        "embed and form",
        '<embed src="https://evil.example/x"><form action="https://evil.example"><button formaction="https://evil.example">go</button></form>',
      ],
      [
        "media",
        '<video src="https://evil.example/v.mp4" poster="https://evil.example/p.png"></video><audio src="https://evil.example/a.mp3"></audio>',
      ],
      [
        "picture source",
        '<picture><source srcset="https://evil.example/t.png"><img src="https://evil.example/t.png" alt="t"></picture>',
      ],
      [
        "style attribute and sheets",
        '<p style="position:fixed;inset:0">x</p><style>body{display:none}</style><link rel="stylesheet" href="https://evil.example/x.css">',
      ],
      [
        "meta refresh and base",
        '<meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/">',
      ],
      [
        "DOM clobbering ids",
        '<a id="__proto__" name="location" href="https://ok.example">x</a><img name="getElementById" alt="y" src="https://a.example/y.png">',
      ],
      ["mXSS through noscript", '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'],
      ["mXSS through math", "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>"],
      [
        "pointer protocols",
        '<a href="user:usr_1">@kris</a> [m](memo:memo_1) [a](attachment:attach_1) [s](shared-message:stream_1/msg_1) [g](giphy:abc) [c](channel:stream_1)',
      ],
      ["KaTeX href", "$\\href{javascript:alert(1)}{x}$ and $\\href{/w/ws_1}{y}$"],
    ])("neutralizes %s", (_label, payload) => {
      const { container } = render(<MarkdownContent content={`<kbd>html</kbd> on\n\n${payload}`} allowHtml />)
      expect(exposure(container)).toEqual(safe)
    })

    it.each([
      ["math inside an HTML block as its TeX", "<p>Inline $x^2$ here</p>", "Inline $x^2$ here"],
      ["a <pre> with no <code>", "<pre>( o.o )\n > ^ <</pre>", "( o.o )\n > ^ <"],
      ["markup inside <pre><code>", "<pre><code>a <b>b</b> c</code></pre>", "a b c"],
    ])("keeps the text of %s", (_label, content, text) => {
      const { container } = render(<MarkdownContent content={content} allowHtml />)
      expect(container.textContent).toContain(text)
    })
  })

  describe("math", () => {
    // KaTeX round-trips the source into a MathML <annotation>, so this reads the
    // TeX the renderer actually parsed rather than its glyph layout.
    const renderedTex = (container: HTMLElement) =>
      [...container.querySelectorAll("annotation[encoding='application/x-tex']")].map((node) => node.textContent)

    it("should render inline math between single dollars", () => {
      const { container } = render(<MarkdownContent content={"Euler: $e^{i\\pi} + 1 = 0$ nice"} />)
      expect(renderedTex(container)).toEqual(["e^{i\\pi} + 1 = 0"])
      expect(container.querySelector(".katex-display")).toBeNull()
      // The sentence around the equation has to survive the text-node splice.
      expect(container.textContent).toContain("Euler:")
      expect(container.textContent).toContain("nice")
    })

    it("should bound the size of user-specified lengths", () => {
      const { container } = render(<MarkdownContent content={"$\\rule{1em}{200em}$"} />)
      const rule = container.querySelector<HTMLElement>(".mord.rule")
      expect(rule?.style.borderTopWidth).toBe("10em")
    })

    it("should surface unparseable TeX instead of dropping it", () => {
      const { container } = render(<MarkdownContent content={"broken $\\frac{1}{x$ oops"} />)
      const error = container.querySelector(".katex-error")
      expect(error).not.toBeNull()
      expect(error).toHaveTextContent("\\frac{1}{x")
      expect(error?.getAttribute("title")).toContain("KaTeX parse error")
    })

    it("should leave prices as text", () => {
      const { container } = render(<MarkdownContent content="costs $5 and $10 total" />)
      expect(renderedTex(container)).toEqual([])
      expect(screen.getByText("costs $5 and $10 total")).toBeInTheDocument()
    })
  })

  describe("attachment display", () => {
    const meta = (filename: string, mimeType: string, display?: string) =>
      `threa-attachment:filename=${filename}&mimeType=${encodeURIComponent(mimeType)}&sizeBytes=10${display ? `&display=${display}` : ""}`

    function MediaProbe() {
      const { mediaAttachmentId } = useMediaGallery()
      return <output data-testid="media">{mediaAttachmentId ?? ""}</output>
    }

    const renderWithAttachments = (
      content: string,
      attachments: Array<{
        id: string
        filename: string
        mimeType: string
        sizeBytes: number
        safetyStatus?: string
        width?: number
        height?: number
      }>
    ) =>
      render(
        <MediaGalleryProvider>
          <AttachmentProvider workspaceId="ws_1" attachments={attachments} contentMarkdown={content}>
            <MarkdownContent content={content} />
          </AttachmentProvider>
          <MediaProbe />
        </MediaGalleryProvider>
      )

    const image = { id: "attach_1", filename: "a.png", mimeType: "image/png", sizeBytes: 10 }

    it("should render a thumbnail button that opens the gallery when an image has inline display", () => {
      renderWithAttachments(`see [a.png](attachment:attach_1 "${meta("a.png", "image/png", "inline")}")`, [image])

      const img = screen.getByAltText("a.png")
      expect(img).toHaveAttribute(
        "src",
        `${API_BASE}/api/workspaces/ws_1/attachments/attach_1/content?variant=thumbnail`
      )
      const button = screen.getByRole("button", { name: "a.png" })
      expect(button.closest("p")).not.toBeNull()

      fireEvent.click(button)
      expect(screen.getByTestId("media")).toHaveTextContent("attach_1")
    })

    it("should download an image over the processing cap when its chip is clicked", async () => {
      const getDownloadUrl = vi
        .spyOn(attachmentsApi, "getDownloadUrl")
        .mockResolvedValue("https://storage.test/a.png?response-content-disposition=attachment")
      try {
        renderWithAttachments(`[a.png](attachment:attach_1 "${meta("a.png", "image/png")}")`, [
          { ...image, sizeBytes: ATTACHMENT_PROCESSING_MAX_BYTES + 1 },
        ])

        fireEvent.click(screen.getByRole("button", { name: /a\.png/ }))

        await waitFor(() =>
          expect(getDownloadUrl.mock.calls).toEqual([["ws_1", "attach_1", { download: true, variant: undefined }]])
        )
        expect(screen.getByTestId("media")).toHaveTextContent("")
      } finally {
        vi.restoreAllMocks()
      }
    })

    it("should open the image drawer, not the message long-press, when an inline image is held on touch", () => {
      vi.spyOn(touchCapableModule, "useTouchCapable").mockReturnValue(true)
      vi.useFakeTimers()
      const messageTouchStart = vi.fn()
      try {
        render(
          <MediaGalleryProvider>
            <AttachmentProvider
              workspaceId="ws_1"
              attachments={[image]}
              contentMarkdown={`[a.png](attachment:attach_1 "${meta("a.png", "image/png", "inline")}")`}
            >
              <div onTouchStart={messageTouchStart}>
                <MarkdownContent content={`[a.png](attachment:attach_1 "${meta("a.png", "image/png", "inline")}")`} />
              </div>
            </AttachmentProvider>
          </MediaGalleryProvider>
        )

        fireEvent.touchStart(screen.getByRole("button", { name: "a.png" }), { touches: [{ clientX: 0, clientY: 0 }] })
        act(() => {
          vi.advanceTimersByTime(LONG_PRESS_THRESHOLD_MS)
        })

        expect({
          drawer: screen.queryByRole("dialog", { name: "Image actions" }) !== null,
          saveImage: screen.queryByRole("button", { name: "Save image" }) !== null,
          messageLongPress: messageTouchStart.mock.calls.length,
        }).toEqual({ drawer: true, saveImage: true, messageLongPress: 0 })
      } finally {
        vi.useRealTimers()
        vi.restoreAllMocks()
      }
    })

    it("should keep the chip when an inline image's row is an E2E octet-stream placeholder", () => {
      renderWithAttachments(`[a.png](attachment:attach_1 "${meta("a.png", "image/png", "inline")}")`, [
        { ...image, filename: "attachment", mimeType: "application/octet-stream" },
      ])

      expect(screen.queryByRole("img")).toBeNull()
      expect(screen.getByRole("button", { name: /a\.png/ })).toBeInTheDocument()
    })

    it("should render inside the paragraph without nesting warnings when text surrounds an inline image", () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const { container } = renderWithAttachments(
          `before [a.png](attachment:attach_1 "${meta("a.png", "image/png", "inline")}") after`,
          [{ ...image, width: 800, height: 400 }]
        )

        const paragraph = container.querySelector("p")
        const button = screen.getByRole("button", { name: "a.png" })
        expect({
          text: paragraph?.textContent,
          buttonInParagraph: paragraph?.contains(button),
          blockDescendants: paragraph?.querySelectorAll("div, p").length,
          reservedBox: { width: button.style.width, aspectRatio: button.style.aspectRatio },
          nestingWarnings: consoleError.mock.calls.filter((call) =>
            /validateDOMNesting|cannot be a descendant|cannot contain a nested/.test(String(call[0]))
          ),
        }).toEqual({
          text: "beforeafter",
          buttonInParagraph: true,
          blockDescendants: 0,
          reservedBox: { width: "400px", aspectRatio: "400 / 200" },
          nestingWarnings: [],
        })
      } finally {
        consoleError.mockRestore()
      }
    })
  })
})
