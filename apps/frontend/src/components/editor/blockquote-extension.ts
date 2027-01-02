import Blockquote from "@tiptap/extension-blockquote"

export const BlockquoteExtension = Blockquote.extend({
  addKeyboardShortcuts() {
    const { Backspace: _joinsLikeAnyOtherBlock, ...shortcuts } = this.parent?.() ?? {}
    return shortcuts
  },
})
