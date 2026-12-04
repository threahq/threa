import { it, expect, vi, beforeEach, afterEach } from "vitest"
import { createRef, type Ref } from "react"
import type { Editor } from "@tiptap/react"
import { act, render, cleanup } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { EmojiEntry, JSONContent } from "@threahq/types"
import { spyOnExport } from "@/test/spy"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import * as giphyModule from "@/hooks/use-giphy-enabled"
import * as streamCommandsModule from "@/hooks/use-stream-commands"
import * as createDocModule from "@/hooks/use-create-doc"
import * as contextsModule from "@/contexts"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { RichEditor, type RichEditorHandle } from "./rich-editor"
import { serializeToMarkdown } from "./editor-markdown"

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
const TADA: EmojiEntry = {
  shortcode: "tada",
  emoji: "🎉",
  type: "native",
  group: "activities",
  order: 1,
  aliases: ["tada"],
  keywords: [],
}
const EMOJIS = [PARROT, TADA]
function emojiData(emojis: EmojiEntry[]) {
  const getEmoji = (shortcode: string) => emojis.find((e) => e.shortcode === shortcode.replace(/^:|:$/g, ""))
  return {
    emojis,
    emojiWeights: {},
    getEmoji,
    toEmoji: (shortcode: string) => getEmoji(shortcode)?.emoji ?? null,
    toShortcode: () => null,
    fromEmoticon: () => null,
  }
}
let EMOJI_DATA = emojiData(EMOJIS)

beforeEach(() => {
  EMOJI_DATA = emojiData(EMOJIS)
  spyOnExport(mentionablesModule, "useMentionables").mockReturnValue((() => ({
    mentionables: [],
    isLoading: false,
  })) as never)
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => EMOJI_DATA) as never)
  spyOnExport(giphyModule, "useGiphyEnabled").mockReturnValue((() => false) as never)
  spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => []) as never)
  spyOnExport(createDocModule, "useCreateDoc").mockReturnValue((() => ({
    enabled: false,
    run: async () => null,
  })) as never)
  spyOnExport(contextsModule, "usePreferences").mockReturnValue((() => ({ preferences: {} })) as never)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

function tree(value: JSONContent, ref: Ref<RichEditorHandle>, onChange: (value: JSONContent) => void) {
  return (
    <QueryClientProvider client={queryClient}>
      <EmojiProvider emojis={EMOJI_DATA.emojis}>
        <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
          <Routes>
            <Route
              path="/w/:workspaceId/s/:streamId"
              element={
                <RichEditor
                  ref={ref}
                  value={value}
                  onChange={onChange}
                  onSubmit={() => undefined}
                  ariaLabel="Message input"
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </EmojiProvider>
    </QueryClientProvider>
  )
}

function mount(initial: JSONContent) {
  const ref = createRef<RichEditorHandle>()
  let value = initial
  const onChange = (next: JSONContent) => {
    value = next
  }
  const view = render(tree(value, ref, onChange))
  return {
    editor: ref.current!.getEditor()!,
    container: view.container,
    rerender: () => view.rerender(tree(value, ref, onChange)),
    current: () => ref.current!.getEditor()!,
  }
}

function type(editor: Editor, text: string) {
  for (const char of text) {
    act(() => {
      const { from, to } = editor.state.selection
      const handled = editor.view.someProp("handleTextInput", (f) =>
        f(editor.view, from, to, char, () => editor.state.tr)
      )
      if (!handled) editor.commands.insertContent(char)
    })
  }
}

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
})
const atom = (shortcode: string, emoji?: string): JSONContent => ({
  type: "emoji",
  attrs: emoji ? { shortcode, emoji } : { shortcode },
})

it("keeps custom and unresolved emoji atoms on load, turns built-in atoms into text", () => {
  const { editor } = mount(paragraph(atom("party_parrot"), atom("tada", "🎉"), atom("gone_emoji")))
  expect({
    content: editor.getJSON().content?.[0].content,
    markdown: serializeToMarkdown(editor.getJSON()),
  }).toEqual({
    content: [
      { type: "emoji", attrs: { shortcode: "party_parrot", emoji: null } },
      { type: "text", text: "🎉" },
      { type: "emoji", attrs: { shortcode: "gone_emoji", emoji: null } },
    ],
    markdown: ":party_parrot:🎉:gone_emoji:",
  })
})

it("keeps a restored custom atom when the emoji list loads after the draft", () => {
  EMOJI_DATA = emojiData([])
  const view = mount(paragraph(atom("party_parrot")))
  EMOJI_DATA = emojiData(EMOJIS)
  view.rerender()
  expect(view.current().getJSON().content?.[0].content).toEqual([
    { type: "emoji", attrs: { shortcode: "party_parrot", emoji: null } },
  ])
})

it("keeps the same focused editor when another member adds an emoji, and converts the new one", () => {
  const view = mount(paragraph())
  act(() => {
    view.editor.view.focus()
  })
  type(view.editor, "hi")
  const blob: EmojiEntry = { ...PARROT, shortcode: "blob", emoji: ":blob:", aliases: ["blob"] }
  EMOJI_DATA = emojiData([...EMOJIS, blob])
  view.rerender()
  type(view.current(), " :blob:")
  expect({
    sameEditor: view.current() === view.editor,
    focused: view.editor.isFocused,
    content: view.editor.getJSON().content?.[0].content,
  }).toEqual({
    sameEditor: true,
    focused: true,
    content: [
      { type: "text", text: "hi " },
      { type: "emoji", attrs: { shortcode: "blob", emoji: null } },
    ],
  })
})

it("draws a custom emoji atom as its image while composing", async () => {
  const { container } = mount(paragraph(atom("party_parrot")))
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const img = container.querySelector('[data-type="emoji"] img')
  expect(img?.getAttribute("src")).toBe(PARROT.imageUrl)
})

it("keeps a custom emoji when a word ending in a colon is typed right after it", () => {
  const { editor } = mount(paragraph(atom("party_parrot")))
  act(() => {
    editor.commands.focus("end")
  })
  type(editor, "tada:")
  expect(editor.getJSON().content?.[0].content).toEqual([
    { type: "emoji", attrs: { shortcode: "party_parrot", emoji: null } },
    { type: "text", text: "tada:" },
  ])
})

it("inserts a typed custom shortcode as an atom that sends as :name:, and a built-in as text", () => {
  const { editor } = mount(paragraph())
  act(() => {
    editor.commands.focus("end")
  })
  type(editor, ":party_parrot: :tada:")
  expect({
    content: editor.getJSON().content?.[0].content,
    markdown: serializeToMarkdown(editor.getJSON()),
  }).toEqual({
    content: [
      { type: "emoji", attrs: { shortcode: "party_parrot", emoji: null } },
      { type: "text", text: " 🎉" },
    ],
    markdown: ":party_parrot: 🎉",
  })
})
