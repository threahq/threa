import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { commandFlagChipStyle, commandValueStyle } from "@/lib/markdown/chip-styles"
import { commandNodeTextSize } from "./command-extension"
import { pillBaseClassName } from "./create-trigger-extension"
import { leadingValueSpan, scanCommandArgs } from "@/lib/markdown/command-args"
import type { CommandArgNames } from "@/lib/markdown/command-list-context"

export interface CommandArgDecorationOptions {
  commandArgsFor: (name: string) => CommandArgNames | null
}

export const CommandArgDecorationPluginKey = new PluginKey("commandArgDecoration")

export const CommandArgDecoration = Extension.create<CommandArgDecorationOptions>({
  name: "commandArgDecoration",

  addOptions() {
    return { commandArgsFor: () => null }
  },

  addProseMirrorPlugins() {
    const options = this.options
    return [
      new Plugin({
        key: CommandArgDecorationPluginKey,
        props: {
          decorations(state) {
            const block = state.doc.firstChild
            const chip = block?.firstChild
            if (!block || !chip || block.type.name !== "paragraph" || chip.type.name !== "slashCommand") return null
            const args = options.commandArgsFor(String(chip.attrs.name ?? ""))
            if (!args) return null
            const anchorPos = 1 + chip.nodeSize
            const raw = state.doc.textBetween(anchorPos, 1 + block.content.size, "\n", (leaf) =>
              leaf.type.name === "hardBreak" ? "\n" : "￼"
            )
            const breakAt = raw.indexOf("\n")
            const text = breakAt === -1 ? raw : raw.slice(0, breakAt)

            const decorations: Decoration[] = []
            const box = `${pillBaseClassName} ${commandNodeTextSize}`
            const valueClass = `${box} bg-muted font-mono ${commandValueStyle}`
            const lead = leadingValueSpan(text, args)
            if (lead) {
              decorations.push(Decoration.node(1, anchorPos, { class: "pr-0 rounded-r-none" }))
              decorations.push(
                Decoration.inline(anchorPos, anchorPos + lead.to, { class: `${valueClass} pl-0 rounded-l-none` })
              )
            }
            for (const span of scanCommandArgs(text, args)) {
              const valueStart = anchorPos + span.to - (span.value?.length ?? 0)
              decorations.push(
                Decoration.inline(anchorPos + span.from, valueStart, {
                  class: `${box} ${commandFlagChipStyle}${span.value ? " pr-0 rounded-r-none" : ""}`,
                })
              )
              if (span.value) {
                decorations.push(
                  Decoration.inline(valueStart, anchorPos + span.to, {
                    class: `${valueClass} pl-0 rounded-l-none`,
                  })
                )
              }
            }
            return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null
          },
        },
      }),
    ]
  },
})
