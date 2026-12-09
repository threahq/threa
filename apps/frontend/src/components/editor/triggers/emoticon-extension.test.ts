import { afterEach, describe, expect, it } from "vitest"
import { Editor } from "@tiptap/core"
import Code from "@tiptap/extension-code"
import CodeBlock from "@tiptap/extension-code-block"
import Document from "@tiptap/extension-document"
import Paragraph from "@tiptap/extension-paragraph"
import Text from "@tiptap/extension-text"
import { EmoticonExtension, keepEmoticonOnEscape } from "./emoticon-extension"

const EMOTICONS: Record<string, string> = { ":)": "🙂", ":p": "😛", ":/": "😕", "<3": "❤️" }

let editor: Editor | null = null

function mount(
  content = "<p></p>",
  toEmoji: (emoticon: string) => string | null = (emoticon) => EMOTICONS[emoticon] ?? null
) {
  const element = document.createElement("div")
  document.body.appendChild(element)
  editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, Code, CodeBlock, EmoticonExtension.configure({ toEmoji })],
    content,
  })
  editor.commands.focus("end")
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = null
})

/** Types the way the browser does: each character is offered to the input rules before it lands. */
function type(text: string) {
  for (const char of text) {
    const { from, to } = editor!.state.selection
    const insert = () => editor!.state.tr.insertText(char, from, to)
    const handled = editor!.view.someProp("handleTextInput", (handler) => handler(editor!.view, from, to, char, insert))
    if (!handled) editor!.view.dispatch(insert())
  }
}

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  editor!.view.dom.dispatchEvent(event)
  return event
}

const paragraphs = () => editor!.state.doc.children.map((node) => node.textContent)

describe("emoticon conversion", () => {
  it.each([
    ["hello :) ", "hello 🙂 "],
    [":p ", "😛 "],
    ["i <3 you", "i ❤️ you"],
    ["meh :/ ", "meh 😕 "],
  ])("converts %j once the word is finished", (typed, expected) => {
    mount()
    type(typed)
    expect(paragraphs()).toEqual([expected])
  })

  it("converts a space that a composition already wrote into the document", async () => {
    mount()
    editor!.commands.insertContent("hello :) ")
    editor!.view.dom.dispatchEvent(new Event("compositionend"))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(paragraphs()).toEqual(["hello 🙂 "])
  })

  it("stays out of code", () => {
    mount("<pre><code></code></pre>")
    type(":) ")
    expect(editor!.getText()).toBe(":) ")

    editor!.destroy()
    mount("<p><code>x</code></p>")
    type(" :) ")
    expect(paragraphs()).toEqual(["x :) "])
  })

  it("leaves a typed emoticon alone once the caret has been elsewhere", () => {
    mount()
    type("thanks :)")
    editor!.commands.setTextSelection(1)
    editor!.commands.focus("end")
    type(" ")
    expect(paragraphs()).toEqual(["thanks :) "])
  })

  it.each([
    [
      "the editor inserts it after a paste event",
      () => {
        editor!.view.dom.dispatchEvent(new Event("paste", { bubbles: true }))
        editor!.commands.insertContent(":)")
      },
    ],
    [
      "the transaction carries the paste mark",
      () => editor!.view.dispatch(editor!.state.tr.insertText(":)").setMeta("paste", true)),
    ],
  ])("should leave a pasted :) as text when a space follows the paste and %s", (_case, paste) => {
    mount()
    type("look ")
    paste()
    type(" ")
    expect(paragraphs()).toEqual(["look :) "])
  })
})

describe("getting the text back", () => {
  it("undoes a conversion on Backspace", () => {
    mount()
    type("hello :) ")
    expect(editor!.commands.undoInputRule()).toBe(true)
    expect(paragraphs()).toEqual(["hello :) "])
    type("there ")
    expect(paragraphs()).toEqual(["hello :) there "])
  })

  it("keeps a word literal after Escape, however the word is finished", () => {
    mount()
    type("hello :)")
    expect(press("Escape").defaultPrevented).toBe(true)
    expect(editor!.can().commitEmoticon()).toBe(false)
    type(" ")
    expect(paragraphs()).toEqual(["hello :) "])
  })

  it("spends the Escape that keeps an emoticon, and leaves every other one to the page", () => {
    const reached: string[] = []
    const listener = () => reached.push(paragraphs()[0])
    document.addEventListener("keydown", listener)
    mount()
    type("hi")
    press("Escape")
    type(" :)")
    press("Escape")
    press("Escape")
    document.removeEventListener("keydown", listener)
    expect(reached).toEqual(["hi", "hi :)"])
  })

  it("keeps the emoticon for a dialog that hears Escape first, which then stays open", () => {
    mount()
    editor!.view.dom.focus()
    const stayedOpen: boolean[] = []
    const dialog = (event: KeyboardEvent) => {
      const keep = keepEmoticonOnEscape(editor)
      if (keep) event.preventDefault()
      stayedOpen.push(keep)
    }
    document.addEventListener("keydown", dialog, { capture: true })
    type("hello :)")
    press("Escape")
    press("Escape")
    document.removeEventListener("keydown", dialog, { capture: true })
    type(" ")
    expect({ stayedOpen, text: paragraphs()[0] }).toEqual({ stayedOpen: [true, false], text: "hello :) " })
  })
})
