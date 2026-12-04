import { afterEach, describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import { createEditorExtensions } from "./editor-extensions"
import { EMOJI_GLYPH_CLASS, EmojiGlyphPluginKey } from "./emoji-glyph-extension"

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
