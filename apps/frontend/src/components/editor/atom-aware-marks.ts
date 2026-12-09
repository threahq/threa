import { Bold } from "@tiptap/extension-bold"
import { Italic } from "@tiptap/extension-italic"
import { Strike } from "@tiptap/extension-strike"
import { ThreaCode } from "@threahq/prosemirror/schema"
import { atomAwareMarkInputRule } from "./atom-aware-input-rules"

export const AtomAwareBold = Bold.extend({
  addKeyboardShortcuts() {
    return {}
  },
  addInputRules() {
    return [
      atomAwareMarkInputRule({
        openMarker: "**",
        closeMarker: "**",
        type: this.type,
      }),
      atomAwareMarkInputRule({
        openMarker: "__",
        closeMarker: "__",
        type: this.type,
      }),
    ]
  },
})

export const AtomAwareItalic = Italic.extend({
  addKeyboardShortcuts() {
    return {}
  },
  addInputRules() {
    return [
      atomAwareMarkInputRule({
        openMarker: "*",
        closeMarker: "*",
        type: this.type,
      }),
      atomAwareMarkInputRule({
        openMarker: "_",
        closeMarker: "_",
        type: this.type,
      }),
    ]
  },
})

export const AtomAwareStrike = Strike.extend({
  addKeyboardShortcuts() {
    return {}
  },
  addInputRules() {
    return [
      atomAwareMarkInputRule({
        openMarker: "~~",
        closeMarker: "~~",
        type: this.type,
      }),
    ]
  },
})

export const AtomAwareCode = ThreaCode.extend({
  exitable: false,
  addKeyboardShortcuts() {
    return {}
  },
  addCommands() {
    const parent = this.parent!()
    const parentToggleCode = parent.toggleCode!
    return {
      ...parent,
      toggleCode: () => (props) => {
        if (!props.editor.isActive(this.name)) props.commands.unsetMark("link")
        return parentToggleCode()(props)
      },
    }
  },
  addInputRules() {
    return [
      atomAwareMarkInputRule({
        openMarker: "`",
        closeMarker: "`",
        type: this.type,
        convertAtomsToText: true,
        dropMarks: ["link"],
      }),
    ]
  },
})
