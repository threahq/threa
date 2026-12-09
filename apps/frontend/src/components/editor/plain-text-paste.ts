import { Fragment, Slice } from "@tiptap/pm/model"
import { getText, getTextSerializersFromSchema, type Editor } from "@tiptap/core"
import type { EditorView } from "@tiptap/pm/view"
import { parseMarkdown, type EmojiLookup, type MentionTypeLookup, type ParseMarkdownOptions } from "./editor-markdown"

export function isPlainTextPaste(view: EditorView): boolean {
  const input = (view as unknown as { input?: { shiftKey?: boolean; lastKeyCode?: number } }).input
  return input?.shiftKey === true && input.lastKeyCode !== 45
}

export function markdownToPlainText(
  editor: Editor,
  markdown: string,
  getMentionType?: MentionTypeLookup,
  getEmoji?: EmojiLookup,
  parseOptions?: ParseMarkdownOptions
): string {
  const parsed = parseMarkdown(markdown, getMentionType, getEmoji, { emojiAsText: true, ...parseOptions })
  const doc = editor.schema.nodeFromJSON(parsed)
  const text = getText(doc, { blockSeparator: "\n", textSerializers: getTextSerializersFromSchema(editor.schema) })
  return text.replace(/\n{2,}/g, "\n").replace(/^\n+|\n+$/g, "")
}

export function insertPlainText(
  editor: Editor,
  text: string,
  getMentionType?: MentionTypeLookup,
  getEmoji?: EmojiLookup,
  parseOptions?: ParseMarkdownOptions
): boolean {
  const normalizedText = text.replace(/\r\n?/g, "\n")

  let plainText = normalizedText
  try {
    plainText = markdownToPlainText(editor, normalizedText, getMentionType, getEmoji, parseOptions)
  } catch {
    plainText = normalizedText
  }

  if (editor.isActive("codeBlock")) {
    return editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(plainText)
        return true
      })
      .run()
  }

  const lines = plainText.split("\n")
  if (lines.length === 1) {
    return editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(plainText)
        return true
      })
      .run()
  }

  const { schema } = editor.state
  const paragraphs = lines.map((line) => schema.nodes.paragraph.create(null, line ? schema.text(line) : null))
  return editor
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.replaceSelection(new Slice(Fragment.fromArray(paragraphs), 1, 1))
      return true
    })
    .run()
}
