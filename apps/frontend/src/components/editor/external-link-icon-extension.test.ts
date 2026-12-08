import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Editor, type Extensions, type JSONContent } from "@tiptap/core"
import { linkFaviconUrl } from "@/api"
import { createEditorExtensions } from "./editor-extensions"
import { serializeToMarkdown } from "./editor-markdown"
import { ExternalLinkIconDecoration } from "./external-link-icon-extension"
import { refreshLinkFavicons, resetLinkFaviconsForTests } from "@/lib/link-favicons"

const editors: Editor[] = []
let faviconRequests: HTMLImageElement[] = []

beforeEach(() => {
  vi.useFakeTimers()
  resetLinkFaviconsForTests()
  faviconRequests = []
  // jsdom never loads images, so the test settles each favicon request itself.
  vi.stubGlobal("Image", function () {
    const image = document.createElement("img")
    faviconRequests.push(image)
    return image
  })
})

afterEach(() => {
  while (editors.length) editors.pop()?.destroy()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function link(text: string, href: string, extra: JSONContent["marks"] = []): JSONContent {
  return { type: "text", text, marks: [...extra, { type: "link", attrs: { href } }] }
}

function paragraph(...content: JSONContent[]): JSONContent {
  return { type: "doc", content: [{ type: "paragraph", content }] }
}

function mountEditor(extensions: Extensions, content?: JSONContent) {
  const el = document.createElement("div")
  document.body.appendChild(el)
  const editor = new Editor({ element: el, extensions, content })
  editor.on("destroy", () => el.remove())
  editors.push(editor)
  return editor
}

function openEditor(content: JSONContent, options: { workspaceId?: string | null; icons?: boolean } = {}) {
  const { workspaceId = "ws_1", icons = true } = options
  const extensions = createEditorExtensions({ placeholder: "x", workspaceId }).filter(
    (extension) => icons || extension.name !== ExternalLinkIconDecoration.name
  )
  return mountEditor(extensions, content)
}

function icons(editor: Editor) {
  return Array.from(editor.view.dom.querySelectorAll<HTMLElement>(".editor-link-icon")).map((icon) => ({
    link: icon.closest("a")?.getAttribute("href") ?? null,
    icon: icon.className.match(/external-link-icon-(\w+)/)?.[1] ?? null,
    favicon: icon.style.getPropertyValue("--external-link-glyph") || null,
  }))
}

function requestedFavicons() {
  return faviconRequests.map((image) => image.getAttribute("src"))
}

function settle(request: number, outcome: "load" | "error") {
  faviconRequests[request].dispatchEvent(new Event(outcome))
}

const docsLink = link("docs", "https://docs.example.com/a")
const docsFavicon = linkFaviconUrl("ws_1", "docs.example.com")

describe("ExternalLinkIconDecoration", () => {
  it("should mark each external link's icon inside its anchor and none for mailto or the app's own links", () => {
    const editor = openEditor(
      paragraph(
        link("pr", "https://github.com/threahq/threa/pull/1"),
        { type: "text", text: " " },
        link("ticket", "https://linear.app/threa/issue/THR-51"),
        { type: "text", text: " " },
        docsLink,
        { type: "text", text: " " },
        link("mail", "mailto:someone@example.com"),
        { type: "text", text: " " },
        link("stream", `${window.location.origin}/w/ws_1/s/stream_1`)
      )
    )

    expect({ icons: icons(editor), requested: requestedFavicons() }).toEqual({
      icons: [
        { link: "https://github.com/threahq/threa/pull/1", icon: "github", favicon: null },
        { link: "https://linear.app/threa/issue/THR-51", icon: "linear", favicon: null },
        { link: "https://docs.example.com/a", icon: "globe", favicon: null },
      ],
      requested: [docsFavicon],
    })
  })

  it("should leave the document, text and markdown as they are without icons", () => {
    const content = paragraph(
      { type: "text", text: "see " },
      link("pr", "https://github.com/threahq/threa/pull/1"),
      { type: "text", text: " and " },
      docsLink
    )
    const read = (editor: Editor) => ({
      json: editor.getJSON(),
      text: editor.getText(),
      domText: editor.view.dom.textContent,
      markdown: serializeToMarkdown(editor.getJSON()),
    })

    const decorated = openEditor(content)
    const plain = openEditor(content, { icons: false })

    expect({ icons: icons(decorated).length, ...read(decorated) }).toEqual({ icons: 2, ...read(plain) })
  })

  it("should ask once for a favicon several editors draw and redraw them all when it loads", () => {
    const first = openEditor(paragraph(docsLink))
    const second = openEditor(paragraph(link("again", "https://docs.example.com/b")))

    settle(0, "load")
    vi.advanceTimersToNextFrame()

    expect({
      requested: requestedFavicons(),
      icons: [...icons(first), ...icons(second)].map((icon) => icon.favicon),
    }).toEqual({
      requested: [docsFavicon],
      icons: [`url("${docsFavicon}")`, `url("${docsFavicon}")`],
    })
  })

  it("should ask for a missed favicon once more after five seconds and then only when its host is announced", () => {
    const editor = openEditor(paragraph(docsLink, { type: "text", text: " " }, link("b", "https://b.example.com/")))

    settle(0, "error")
    settle(1, "error")
    vi.advanceTimersByTime(5_000)
    settle(2, "error")
    settle(3, "error")
    vi.advanceTimersByTime(120_000)
    editor.commands.insertContentAt(1, "typing ")
    const requestedBeforeAnnouncement = requestedFavicons().length
    refreshLinkFavicons("ws_1", ["docs.example.com"])
    settle(4, "load")
    vi.advanceTimersToNextFrame()

    expect({
      requestedBeforeAnnouncement,
      requested: requestedFavicons().slice(4),
      icons: icons(editor).map((icon) => icon.favicon ?? icon.icon),
    }).toEqual({
      requestedBeforeAnnouncement: 4,
      requested: [docsFavicon],
      icons: [`url("${docsFavicon}")`, "globe"],
    })
  })
})
