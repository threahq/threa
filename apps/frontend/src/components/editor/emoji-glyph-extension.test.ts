import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Editor } from "@tiptap/core"
import { getEmojiArtUrl } from "@threahq/types"
import { createDocumentExtensions, createEditorExtensions } from "./editor-extensions"
import {
  EMOJI_ART_CLASS,
  EMOJI_GLYPH_CLASS,
  EMOJI_SPACE_CLASS,
  EmojiGlyphPluginKey,
  emojiArtKey,
  resetEmojiArtForTests,
} from "./emoji-glyph-extension"
import * as Y from "yjs"

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
})

const NO_POPUP = { onStart: () => {}, onUpdate: () => {}, onExit: () => {}, onKeyDown: () => false }

function mount(html: string, max: number | null = 3): Editor {
  editor?.destroy()
  editor = new Editor({
    element: document.createElement("div"),
    extensions: createEditorExtensions({
      placeholder: "",
      emojiSuggestion: { items: () => [], render: () => NO_POPUP },
      toEmoji: (shortcode) => ({ tada: "🎉", party_parrot: ":party_parrot:" })[shortcode] ?? null,
    }),
    content: html,
  })
  editor.view.dispatch(editor.state.tr.setMeta(EmojiGlyphPluginKey, max))
  return editor
}

const large = (target: Editor) =>
  Array.from(target.view.dom.querySelectorAll(`[class="${EMOJI_GLYPH_CLASS}"]`), (span) => span.textContent)

describe("EmojiGlyphExtension", () => {
  it("shows a draft large only while it is emoji and within the limit", () => {
    expect({
      emojiOnly: large(mount("<p>🎉 👍🏽</p><p>🇸🇪</p>")),
      withText: large(mount("<p>🎉 shipped</p>")),
      overLimit: large(mount("<p>🎉🎉🎉🎉</p>")),
      inCode: large(mount("<p><code>🎉</code></p>")),
      lineBreak: large(mount("<p>🎉<br>🎉</p>")),
      trailingBreak: large(mount("<p>🎉<br></p>")),
      turnedOff: large(mount("<p>🎉</p>", null)),
    }).toEqual({
      emojiOnly: ["🎉", "👍🏽", "🇸🇪"],
      withText: [],
      overLimit: [],
      inCode: [],
      lineBreak: [],
      trailingBreak: ["🎉"],
      turnedOff: [],
    })
  })

  it("keeps the emoji large while a shortcode is typed after them, and drops them once real text follows", () => {
    const target = mount("<p>🎉</p>")
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    target.commands.insertContent(" :he")
    const whileTyping = large(target)
    target.commands.insertContent("y there")
    expect({ whileTyping, afterText: large(target) }).toEqual({ whileTyping: ["🎉"], afterText: [] })
  })

  it("shows a draft holding custom emoji atoms large, until a word joins it", () => {
    const parrot = '<span data-type="emoji" data-shortcode="party_parrot"></span>'
    const largeAtoms = (target: Editor) =>
      Array.from(
        target.view.dom.querySelectorAll(`[data-type="emoji"]`),
        (el) => el.className.includes(EMOJI_GLYPH_CLASS) && el.getAttribute("data-shortcode")
      )
    const alone = largeAtoms(mount(`<p>${parrot}</p>`))
    const mixed = mount(`<p>${parrot}🎉</p>`)
    const withBuiltIn = { atoms: largeAtoms(mixed), text: large(mixed) }
    const withWord = mount(`<p>${parrot}</p>`)
    withWord.commands.setTextSelection(withWord.state.doc.content.size - 1)
    withWord.commands.insertContent(" shipped")
    expect({ alone, withBuiltIn, withWord: largeAtoms(withWord) }).toEqual({
      alone: ["party_parrot"],
      withBuiltIn: { atoms: ["party_parrot"], text: ["🎉"] },
      withWord: [false],
    })
  })

  it("follows the limit when it changes", () => {
    const target = mount("<p>🎉🎉</p>", 1)
    const before = large(target)
    target.view.dispatch(target.state.tr.setMeta(EmojiGlyphPluginKey, 2))
    expect({ before, after: large(target) }).toEqual({ before: [], after: ["🎉🎉"] })
  })
})

describe("EmojiArtDecoration", () => {
  let imageRequests: HTMLImageElement[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    resetEmojiArtForTests()
    imageRequests = []
    // jsdom never loads images, so each test settles the requests itself.
    vi.stubGlobal("Image", function () {
      const image = document.createElement("img")
      imageRequests.push(image)
      return image
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const art = (glyph: string) => getEmojiArtUrl("ws_1", glyph)

  function open(html: string, workspaceId: string | null = "ws_1"): Editor {
    editor?.destroy()
    editor = new Editor({
      element: document.createElement("div"),
      extensions: createEditorExtensions({ placeholder: "", workspaceId }),
      content: html,
    })
    return editor
  }

  const painted = (target: Editor) =>
    Array.from(target.view.dom.querySelectorAll<HTMLElement>(`.${EMOJI_ART_CLASS}`), (span) => ({
      text: span.textContent,
      image: span.style.getPropertyValue("--emoji-art"),
    }))

  const spaced = (target: Editor) =>
    Array.from(target.view.dom.querySelectorAll(`.${EMOJI_SPACE_CLASS}`), (span) => span.textContent)

  const requested = () => imageRequests.map((image) => image.getAttribute("src"))

  function settle(src: string, outcome: "load" | "error") {
    for (const image of imageRequests) if (image.getAttribute("src") === src) image.dispatchEvent(new Event(outcome))
    vi.advanceTimersToNextFrame()
  }

  it("paints a typed emoji with its image only once the image has loaded", () => {
    const target = open("<p>hi</p>")
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    target.commands.insertContent(" 👍🏽")
    const beforeLoad = { painted: painted(target), spaced: spaced(target) }
    settle(art("👍🏽"), "load")

    expect({
      requested: requested(),
      beforeLoad,
      afterLoad: { painted: painted(target), spaced: spaced(target) },
    }).toEqual({
      requested: [art("👍🏽")],
      beforeLoad: { painted: [], spaced: ["👍🏽"] },
      afterLoad: { painted: [{ text: "👍🏽", image: `url("${art("👍🏽")}")` }], spaced: ["👍🏽"] },
    })
  })

  it("leaves an emoji as its character, in the room it would be painted in, when its image fails", () => {
    const target = open("<p>🎉 and 🇸🇪</p>")
    settle(art("🎉"), "error")
    settle(art("🇸🇪"), "load")

    expect({ painted: painted(target), spaced: spaced(target) }).toEqual({
      painted: [{ text: "🇸🇪", image: `url("${art("🇸🇪")}")` }],
      spaced: ["🎉", "🇸🇪"],
    })
  })

  it("asks again for an image that failed when another editor opens on it", () => {
    open("<p>🎉</p>")
    settle(art("🎉"), "error")
    const target = open("<p>🎉</p>")
    settle(art("🎉"), "load")

    expect({ requested: requested(), painted: painted(target) }).toEqual({
      requested: [art("🎉"), art("🎉")],
      painted: [{ text: "🎉", image: `url("${art("🎉")}")` }],
    })
  })

  it("never paints or asks for emoji in code, and paints none for text-presented characters", () => {
    const target = open("<p><code>🎉</code> © 1</p><pre><code>🚀</code></pre><p>❤️</p>")
    settle(art("❤️"), "load")

    expect({ requested: requested(), painted: painted(target), spaced: spaced(target) }).toEqual({
      requested: [art("❤️")],
      painted: [{ text: "❤️", image: `url("${art("❤️")}")` }],
      spaced: ["❤️"],
    })
  })

  it("drops the image when an edit puts the emoji in code, and paints a loaded emoji typed elsewhere at once", () => {
    const target = open("<p>🎉 one</p><p>two</p>")
    settle(art("🎉"), "load")
    target.chain().setTextSelection({ from: 1, to: 3 }).toggleCode().run()
    const inCode = painted(target)
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    target.commands.insertContent("🎉")

    expect({ inCode, typedElsewhere: painted(target), requested: requested() }).toEqual({
      inCode: [],
      typedElsewhere: [{ text: "🎉", image: `url("${art("🎉")}")` }],
      requested: [art("🎉")],
    })
  })

  it("keeps the document, text and DOM text as they are", () => {
    const html = "<p>ship 🚀 it 👨‍👩‍👧</p>"
    const read = (target: Editor) => ({
      json: target.getJSON(),
      text: target.getText(),
      dom: target.view.dom.textContent,
    })
    const plain = read(open(html, null))
    const target = open(html)
    settle(art("🚀"), "load")
    settle(art("👨‍👩‍👧"), "load")

    expect({ painted: painted(target).length, ...read(target) }).toEqual({ painted: 2, ...plain })
  })

  it.each<[string, string, (target: Editor) => void]>([
    ["typing before an emoji", "<p>a 🎉 b</p>", (t) => t.chain().setTextSelection(1).insertContent("xy ").run()],
    ["deleting an emoji", "<p>a 🎉 b 🚀</p>", (t) => t.commands.deleteRange({ from: 3, to: 5 })],
    ["splitting between two emoji", "<p>🎉 🚀</p>", (t) => t.chain().setTextSelection(4).splitBlock().run()],
    ["joining two paragraphs", "<p>🎉</p><p>🚀</p>", (t) => t.chain().setTextSelection(5).joinBackward().run()],
    [
      "pasting several paragraphs",
      "<p>a 🎉</p>",
      (t) => t.chain().setTextSelection(2).insertContent("<p>🚀 x</p><p>y 🎉</p><p>🚀</p>").run(),
    ],
    ["adding a code mark", "<p>🎉 🚀</p>", (t) => t.chain().setTextSelection({ from: 1, to: 3 }).setCode().run()],
    [
      "removing a code mark",
      "<p><code>🎉</code> 🚀</p>",
      (t) => t.chain().setTextSelection({ from: 1, to: 3 }).unsetCode().run(),
    ],
    ["converting to a code block", "<p>x</p><p>🎉 🚀</p>", (t) => t.chain().setTextSelection(5).setCodeBlock().run()],
    ["replacing the document", "<p>🎉</p>", (t) => t.commands.setContent("<p>🚀 a</p><p>b 🎉</p>")],
    [
      "replacing the document with the same content",
      "<p>🎉 a</p><p>b 🚀</p>",
      (t) => t.commands.setContent("<p>🎉 a</p><p>b 🚀</p>"),
    ],
    [
      "replacing the document but its first block",
      "<p>🎉 a</p><p>b</p>",
      (t) => t.commands.setContent("<p>🎉 a</p><p>🚀 c d</p>"),
    ],
    [
      "replacing the document but its last block",
      "<p>a</p><p>🎉 b</p>",
      (t) => t.commands.setContent("<p>🚀 x y</p><p>🎉 b</p>"),
    ],
    [
      "one step replacing the whole document that changes one middle block",
      "<p>🎉</p><p>a</p><p>🚀</p>",
      (t) =>
        t.view.dispatch(
          t.state.tr.replaceWith(
            0,
            t.state.doc.content.size,
            t.schema.nodeFromJSON({
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "🎉" }] },
                { type: "paragraph", content: [{ type: "text", text: "b 🎉 c" }] },
                { type: "paragraph", content: [{ type: "text", text: "🚀" }] },
              ],
            }).content
          )
        ),
    ],
    [
      "typing an emoji beside the same emoji",
      "<p>🎉🎉 a 🚀</p>",
      (t) => t.chain().setTextSelection(3).insertContent("🎉").run(),
    ],
    [
      "inserting a paragraph identical to its neighbours",
      "<p>🎉</p><p>🎉</p><p>🚀</p>",
      (t) => t.commands.insertContentAt(4, "<p>🎉</p>"),
    ],
    ["typing an emoji whose image has not loaded", "<p>🎉 a</p>", (t) => t.commands.insertContentAt(4, " 🎊")],
    [
      "editing inside a list nested in a blockquote",
      "<p>🎉</p><blockquote><ul><li><p>a 🚀</p></li><li><p>b</p></li></ul></blockquote><p>🚀</p>",
      (t) => t.commands.insertContentAt(8, "🎉 "),
    ],
    [
      "editing two distant blocks in one transaction",
      "<p>🎉 a</p><p>🚀</p><p>b 🎉</p>",
      (t) => t.view.dispatch(t.state.tr.insertText("x", 13).insertText("y", 2)),
    ],
  ])("redraws incrementally to what a full rebuild draws after %s", (_, html, edit) => {
    const target = open(html)
    settle(art("🎉"), "load")
    settle(art("🚀"), "load")
    edit(target)
    const drawn = () => ({
      ranges: emojiArtKey
        .getState(target.state)!
        .decorations.find()
        .map((d) => [d.from, d.to])
        .sort((a, b) => a[0] - b[0]),
      html: target.view.dom.innerHTML,
    })
    const incremental = drawn()
    target.view.dispatch(target.state.tr.setMeta(emojiArtKey, true))

    expect(incremental).toEqual(drawn())
  })

  it("paints emoji in the collaborative document editor", () => {
    editor?.destroy()
    editor = new Editor({
      element: document.createElement("div"),
      extensions: createDocumentExtensions({ ydoc: new Y.Doc(), awareness: null, workspaceId: "ws_1" }),
    })
    editor.commands.setContent("<p>🎉</p>")
    settle(art("🎉"), "load")

    expect(painted(editor)).toEqual([{ text: "🎉", image: `url("${art("🎉")}")` }])
  })
})
