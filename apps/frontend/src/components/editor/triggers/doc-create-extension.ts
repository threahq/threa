import type { Editor, Range } from "@tiptap/core"
import { PluginKey, TextSelection } from "@tiptap/pm/state"
import { createInlineSearchExtension, type InlineSearchOptions } from "./inline-search-extension"
import { isNewDoc, type DocSuggestionItem, type NewDocItem } from "./use-doc-suggestion"

export const DocCreatePluginKey = new PluginKey("docCreate")

type DocCreateItem = DocSuggestionItem | NewDocItem

export type DocCreateOptions = InlineSearchOptions<DocCreateItem>

interface CreatedDoc {
  id: string
  displayName: string | null
}

export const DocCreateExtension = createInlineSearchExtension<DocCreateItem>({
  name: "docCreate",
  trigger: "/doc",
  pluginKey: DocCreatePluginKey,
  insert: (chain, item) =>
    isNewDoc(item) ? chain : chain.insertDocEmbed({ docId: item.id, title: item.displayName ?? "" }),
}).extend({
  addStorage() {
    return { ...this.parent?.(), pending: false }
  },
})

const docCreateStorage = (editor: Editor) =>
  (editor.storage as unknown as Record<string, { pending?: boolean } | undefined>).docCreate

export const isDocCreatePending = (editor: Editor) => docCreateStorage(editor)?.pending === true

const currentMatch = (editor: Editor) =>
  DocCreatePluginKey.getState(editor.state) as { active: boolean; range: Range; text: string } | undefined

export async function linkNewDoc(editor: Editor, create: () => Promise<CreatedDoc | null>) {
  const picked = currentMatch(editor)?.text
  const storage = docCreateStorage(editor)
  if (storage) storage.pending = true
  try {
    const doc = await create()
    const match = currentMatch(editor)
    if (!doc || editor.isDestroyed || !picked || !match?.active || !titleUnchanged(match.text, picked)) return doc
    const { from } = match.range
    const to = from + picked.length + (match.text.startsWith(" ", picked.length) ? 1 : 0)
    const caret = editor.state.selection.to
    editor
      .chain()
      .setTextSelection({ from, to })
      .insertDocEmbed({ docId: doc.id, title: doc.displayName ?? "" })
      .command(({ tr }) => {
        tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(caret)))
        return true
      })
      .run()
    return doc
  } finally {
    if (storage) storage.pending = false
  }
}

const titleUnchanged = (text: string, picked: string) =>
  text.startsWith(picked) && (text.length === picked.length || /\s/.test(text[picked.length]))

export function takeOverNewDoc(
  create: (title: string) => Promise<CreatedDoc | null>,
  open: (docId: string) => void
): NonNullable<DocCreateOptions["takeOver"]> {
  return ({ editor, item }) => {
    if (isDocCreatePending(editor)) return true
    if (!isNewDoc(item)) return false
    void linkNewDoc(editor, () => create(item.title)).then((doc) => doc && open(doc.id))
    return true
  }
}
