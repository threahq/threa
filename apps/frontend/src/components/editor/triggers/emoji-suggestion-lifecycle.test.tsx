import { describe, it, expect, afterEach } from "vitest"
import { act, fireEvent, render } from "@testing-library/react"
import { VirtuosoMockContext } from "react-virtuoso"
import { Editor } from "@tiptap/core"
import Document from "@tiptap/extension-document"
import Paragraph from "@tiptap/extension-paragraph"
import Text from "@tiptap/extension-text"
import type { EmojiEntry } from "@threahq/types"
import { useEmojiSuggestion } from "./use-emoji-suggestion"
import { EmojiExtension } from "./emoji-extension"

function make(shortcode: string, order: number): EmojiEntry {
  return { shortcode, emoji: `E${order}`, type: "native", group: "smileys", order, aliases: [shortcode], keywords: [] }
}

const PARROT: EmojiEntry = {
  shortcode: "party_parrot",
  emoji: ":party_parrot:",
  type: "custom",
  group: "custom",
  order: 0,
  aliases: ["party_parrot"],
  keywords: [],
  imageUrl: "https://cdn.example/party_parrot.png",
}

const EMOJIS = [make("smile", 0), make("smiley", 1), make("smirk", 2), PARROT]

let editor: Editor | null = null
let active = false

function Harness() {
  const { suggestionConfig, renderEmojiGrid, isActive } = useEmojiSuggestion({ emojis: EMOJIS, emojiWeights: {} })
  active = isActive
  if (!editor) {
    const element = document.createElement("div")
    document.body.appendChild(element)
    editor = new Editor({
      element,
      extensions: [
        Document,
        Paragraph,
        Text,
        EmojiExtension.configure({ suggestion: suggestionConfig, toEmoji: () => null }),
      ],
      content: "<p></p>",
    })
  }
  return <>{renderEmojiGrid()}</>
}

afterEach(() => {
  if (editor && !editor.isDestroyed) editor.destroy()
  editor = null
  active = false
})

const settle = () =>
  act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

const pressKey = (key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  editor!.view.dom.dispatchEvent(event)
  return event
}

const pickHighlighted = () => pressKey("Enter")

async function press(key: string) {
  let event!: KeyboardEvent
  await act(async () => {
    event = pressKey(key)
  })
  return event.defaultPrevented
}

async function openPicker() {
  render(<Harness />)
  await act(async () => {
    editor!.commands.insertContent(":sm")
  })
  await settle()
  expect(active).toBe(true)
}

describe("emoji suggestion lifecycle", () => {
  it("drops the picker after a pick", async () => {
    await openPicker()

    await act(async () => {
      pickHighlighted()
    })
    await settle()

    expect({ active, grid: document.querySelector("[data-emoji-grid]") }).toEqual({ active: false, grid: null })
  })

  it("drops the picker when a suggestion update resolves after the pick", async () => {
    await openPicker()

    await act(async () => {
      editor!.commands.insertContent("i")
      pickHighlighted()
    })
    await settle()

    expect(active).toBe(false)
    expect(document.querySelector("[data-emoji-grid]")).toBeNull()
  })

  it("never opens when the caret merely arrows onto a colon", async () => {
    render(<Harness />)
    await act(async () => {
      editor!.commands.insertContent("a : b")
    })
    await settle()
    expect(active).toBe(false)

    await act(async () => {
      editor!.commands.setTextSelection(4)
    })
    await settle()

    expect(active).toBe(false)
    expect(document.querySelector("[data-emoji-grid]")).toBeNull()
  })

  it("should keep the picker open when a keyboard word correction lands while it is open", async () => {
    await openPicker()

    await act(async () => {
      editor!.commands.insertContentAt({ from: 1, to: 4 }, ": smirk")
    })
    await settle()

    expect({ active, text: editor!.getText() }).toEqual({ active: true, text: ": smirk" })
  })

  it("leaves Left/Right to the caret until a vertical arrow commits to the grid", async () => {
    await openPicker()

    const keys = ["ArrowLeft", "ArrowRight", "End", "ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp", "ArrowLeft"]
    const consumed: boolean[] = []
    for (const key of keys) consumed.push(await press(key))
    expect(consumed).toEqual([false, false, false, true, true, true, true, false])
  })

  it("hands Left/Right back to the caret once the user types again", async () => {
    await openPicker()
    expect(await press("ArrowDown")).toBe(true)

    await act(async () => {
      editor!.commands.insertContent("i")
    })
    await settle()

    expect({ active, consumed: await press("ArrowRight") }).toEqual({ active: true, consumed: false })
  })

  it("inserts a picked custom emoji as an atom, its image in the grid, and a built-in as text", async () => {
    render(<Harness />)
    await act(async () => {
      editor!.commands.insertContent(":party")
    })
    await settle()
    const gridImage = document.querySelector("[data-emoji-grid] img")?.getAttribute("src")
    await act(async () => {
      pickHighlighted()
    })
    await settle()
    await act(async () => {
      editor!.commands.insertContent(":smi")
    })
    await settle()
    await act(async () => {
      pickHighlighted()
    })
    await settle()

    expect({ gridImage, content: editor!.getJSON().content?.[0].content }).toEqual({
      gridImage: PARROT.imageUrl,
      content: [
        { type: "emoji", attrs: { shortcode: "party_parrot", emoji: null } },
        { type: "text", text: " E0 " },
      ],
    })
  })

  it("sections a bare colon by category with custom last and tabs to jump, and lists a typed query flat", async () => {
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 400, itemHeight: 34 }}>
        <Harness />
      </VirtuosoMockContext.Provider>
    )
    const grid = () => document.querySelector("[data-emoji-grid]")
    const shown = () => ({
      headers: ["Smileys & emotion", "Custom"].filter((label) => grid()?.textContent?.includes(label)),
      options: [...(grid()?.querySelectorAll('[role="option"]') ?? [])].map((o) => o.getAttribute("aria-label")),
      tabs: [...(grid()?.querySelectorAll('[aria-label="Emoji categories"] button') ?? [])].map((b) =>
        b.getAttribute("aria-label")
      ),
    })
    const selected = () => grid()?.querySelector('[data-selected="true"]')?.getAttribute("aria-label")

    await act(async () => {
      editor!.commands.insertContent(":")
    })
    await settle()
    const browsing = shown()

    await act(async () => {
      fireEvent.click(grid()!.querySelector('[aria-label="Emoji categories"] button[aria-label="Custom"]')!)
    })
    const afterJump = {
      selected: selected(),
      current: grid()?.querySelector('[aria-current="true"]')?.getAttribute("aria-label"),
    }

    await act(async () => {
      editor!.commands.insertContent("s")
    })
    await settle()

    expect({ browsing, afterJump, searching: shown() }).toEqual({
      browsing: {
        headers: ["Smileys & emotion", "Custom"],
        options: [":smile:", ":smiley:", ":smirk:", ":party_parrot:"],
        tabs: ["Smileys & emotion", "Custom"],
      },
      afterJump: { selected: ":party_parrot:", current: "Custom" },
      searching: { headers: [], options: [":smile:", ":smiley:", ":smirk:"], tabs: [] },
    })
  })
})
