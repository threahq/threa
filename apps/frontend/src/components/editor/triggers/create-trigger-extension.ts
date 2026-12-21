import type { Node } from "@tiptap/core"
import { ReactNodeViewRenderer, type Editor, type ReactNodeViewProps } from "@tiptap/react"
import type { ComponentType } from "react"
import Suggestion from "@tiptap/suggestion"
import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import { currentWordContainsBacktick } from "../markdown-guards"
import { showOnTypingOnly, withKeyboardCorrectionTolerance } from "./keyboard-correction-match"
import { withSpacedQuery } from "./spaced-query-match"
import { currentSuggestionRange } from "./suggestion-range"
import { withClassName } from "./with-class-name"

export interface TriggerExtensionConfig<TItem, TAttrs extends object> {
  node: Node
  pluginKey: PluginKey
  char: string
  startOfLine?: boolean
  allowToIncludeChar?: boolean
  spacedQuery?: boolean
  getClassName: (attrs: TAttrs) => string
  mapPropsToAttrs: (item: TItem) => TAttrs
  nodeView?: ComponentType<ReactNodeViewProps>
  onSelectItem?: (ctx: { editor: Editor; range: { from: number; to: number }; item: TItem }) => boolean
}

export interface TriggerExtensionOptions<TItem> {
  suggestion: {
    items: (props: { query: string }) => TItem[] | Promise<TItem[]>
    render: () => {
      onStart: (props: SuggestionProps<TItem>) => void
      onUpdate: (props: SuggestionProps<TItem>) => void
      onExit: (props: SuggestionProps<TItem>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
}

export const pillBaseClassName = "inline rounded-inline px-1 py-0.5"

export function definedAttributes(attrs: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(attrs)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => [key, String(value)])
  )
}

function hasItems<TItem>(items: (props: { query: string }) => TItem[] | Promise<TItem[]>, query: string): boolean {
  const result = items({ query })
  return Array.isArray(result) && result.length > 0
}

export function createTriggerExtension<TItem, TAttrs extends object>(config: TriggerExtensionConfig<TItem, TAttrs>) {
  const {
    node,
    pluginKey,
    char,
    startOfLine = false,
    allowToIncludeChar = false,
    spacedQuery = false,
    getClassName,
    mapPropsToAttrs,
    nodeView,
    onSelectItem,
  } = config

  const name = node.name

  return node.extend<TriggerExtensionOptions<TItem>>({
    addStorage() {
      return { popupVisible: false }
    },

    addOptions() {
      return {
        suggestion: {
          items: () => [],
          render: () => ({
            onStart: () => {},
            onUpdate: () => {},
            onExit: () => {},
            onKeyDown: () => false,
          }),
        },
      }
    },

    renderHTML(props) {
      return withClassName(this.parent!(props), `${pillBaseClassName} ${getClassName(props.node.attrs as TAttrs)}`)
    },

    ...(nodeView
      ? {
          addNodeView: () =>
            ReactNodeViewRenderer(nodeView, {
              attrs: ({ HTMLAttributes }) => ({ ...definedAttributes(HTMLAttributes), "data-type": name }),
            }),
        }
      : {}),

    addProseMirrorPlugins() {
      const { items } = this.options.suggestion
      const matchSuggestion = withKeyboardCorrectionTolerance(pluginKey, this.editor)

      return [
        Suggestion({
          editor: this.editor,
          pluginKey,
          char,
          allowSpaces: false,
          allowToIncludeChar,
          startOfLine,
          findSuggestionMatch: spacedQuery
            ? withSpacedQuery(matchSuggestion, (query) => hasItems(items, query))
            : matchSuggestion,
          shouldShow: showOnTypingOnly(pluginKey, this.editor),
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from)

            for (let depth = $from.depth; depth >= 0; depth--) {
              const node = $from.node(depth)
              if (node.type.name === "codeBlock") {
                return false
              }
            }

            const marks = $from.marks()
            if (marks.some((mark) => mark.type.name === "code")) {
              return false
            }

            const storedMarks = state.storedMarks || $from.marks()
            if (storedMarks.some((mark) => mark.type.name === "code")) {
              return false
            }

            if (currentWordContainsBacktick($from)) {
              return false
            }

            return true
          },
          ...this.options.suggestion,
          command: ({ editor, range, props }) => {
            const item = props as TItem
            const liveRange = currentSuggestionRange(pluginKey, editor, range)
            if (onSelectItem?.({ editor, range: liveRange, item })) return
            const attrs = mapPropsToAttrs(item)

            const { $from } = editor.state.selection
            const { storedMarks } = editor.state
            const currentMarks = storedMarks || $from.marks()
            const marks = currentMarks.map((mark: { type: { name: string }; attrs: Record<string, unknown> }) => ({
              type: mark.type.name,
              attrs: mark.attrs,
            }))

            editor
              .chain()
              .focus()
              .deleteRange(liveRange)
              .insertContent([
                { type: name, attrs, marks },
                { type: "text", text: " ", marks },
              ])
              .run()
          },
        }),
      ]
    },
  })
}
