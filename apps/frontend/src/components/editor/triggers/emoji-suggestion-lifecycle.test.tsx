import { describe, it, expect, afterEach } from "vitest"
import type { ContextType } from "react"
import { act, render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import { AuthContext } from "@/auth"
import { resetWorkspaceStoreCache, seedWorkspaceCache } from "@/stores/workspace-store"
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

/** Dispatches a key and reports whether the grid consumed it. */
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

    // What a phone keyboard produces: its pending text change reaches the
    // editor in the same task as the pick, so the suggestion plugin's async
    // update lands after the pick has already ended the suggestion.
    await act(async () => {
      editor!.commands.insertContent("i")
      pickHighlighted()
    })
    await settle()

    expect(active).toBe(false)
    expect(document.querySelector("[data-emoji-grid]")).toBeNull()
  })

  it("drops the picker when the editor is destroyed under it", async () => {
    await openPicker()

    await act(async () => {
      editor!.destroy()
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

  it("leaves Left/Right to the caret until a vertical arrow commits to the grid", async () => {
    await openPicker()

    // Left off the first cell still hands the caret back to the editor.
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

  it("hands Left/Right back to the caret once the caret moves inside the query", async () => {
    await openPicker()
    expect(await press("ArrowDown")).toBe(true)

    await act(async () => {
      editor!.commands.setTextSelection(editor!.state.selection.from - 1)
    })
    await settle()

    expect({ active, consumed: await press("ArrowRight") }).toEqual({ active: true, consumed: false })
  })

  it("keeps the picker while the suggestion is still running", async () => {
    await openPicker()

    await act(async () => {
      editor!.commands.insertContent("i")
    })
    await settle()

    expect(active).toBe(true)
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

  it("links a member to the Emoji settings page, and Enter still picks", async () => {
    seedWorkspaceCache("ws_1", {
      workspace: { id: "ws_1" } as Parameters<typeof seedWorkspaceCache>[1]["workspace"],
      users: [{ id: "usr_1", workspaceId: "ws_1", workosUserId: "workos_1", role: "member" }] as Parameters<
        typeof seedWorkspaceCache
      >[1]["users"],
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
    })
    render(
      <AuthContext.Provider value={{ user: { id: "workos_1" } } as unknown as ContextType<typeof AuthContext>}>
        <MemoryRouter initialEntries={["/w/ws_1"]}>
          <Routes>
            <Route
              path="/w/:workspaceId"
              element={
                <SettingsProvider>
                  <Harness />
                </SettingsProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    )
    await act(async () => {
      editor!.commands.insertContent(":smi")
    })
    await settle()
    const href = screen.getByRole("link", { name: "Add emoji" }).getAttribute("href")
    await act(async () => {
      pickHighlighted()
    })
    await settle()
    resetWorkspaceStoreCache()

    expect({
      settings: new URLSearchParams(href!.split("?")[1]).get("settings"),
      content: editor!.getJSON().content?.[0].content,
    }).toEqual({ settings: "workspace-emoji", content: [{ type: "text", text: "E0 " }] })
  })
})
