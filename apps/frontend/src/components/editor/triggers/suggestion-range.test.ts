import { afterEach, describe, it, expect } from "vitest"
import { Editor } from "@tiptap/core"
import type { SuggestionProps } from "@tiptap/suggestion"
import { createEditorExtensions } from "../editor-extensions"
import type { EmojiEntry } from "@threahq/types"

const SHRUG: EmojiEntry = {
  shortcode: "shrug",
  emoji: "🤷",
  type: "native",
  group: "people",
  order: 0,
  aliases: ["shrug"],
  keywords: [],
}

const MENTIONABLE = { id: "usr_1", slug: "ada", name: "Ada", type: "user" as const }

const editors: Editor[] = []

function makeEditor(trigger: "emoji" | "mention") {
  let command: ((item: unknown) => void) | null = null
  let frozen = false
  const hold = (props: SuggestionProps<unknown>) => {
    if (!frozen) command = props.command
  }
  const render = () => ({
    onStart: hold,
    onUpdate: hold,
    onExit: () => {},
    onKeyDown: () => false,
  })

  const extensions = createEditorExtensions({
    placeholder: "x",
    ...(trigger === "emoji"
      ? { emojiSuggestion: { items: () => [SHRUG], render }, toEmoji: () => null }
      : { mentionSuggestion: { items: () => [MENTIONABLE], render } }),
  })

  const element = document.createElement("div")
  document.body.appendChild(element)
  const editor = new Editor({ element, extensions, content: "" })
  editor.on("destroy", () => element.remove())
  editors.push(editor)
  editor.commands.focus()
  return {
    editor,
    freeze: () => {
      frozen = true
    },
    pick: () => command?.(trigger === "emoji" ? SHRUG : MENTIONABLE),
  }
}

function typeText(editor: Editor, text: string) {
  for (const char of text) editor.view.dispatch(editor.state.tr.insertText(char))
}

const popupRendered = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  while (editors.length) editors.pop()?.destroy()
})

describe("a pick after the doc moved under the popup", () => {
  it("replaces the emoji trigger's current text, not the text it was rendered with", async () => {
    const { editor, pick, freeze } = makeEditor("emoji")
    typeText(editor, ":shr")
    await popupRendered()
    freeze()

    typeText(editor, "u")
    pick()

    expect(editor.getText()).toBe("🤷 ")
  })
})
