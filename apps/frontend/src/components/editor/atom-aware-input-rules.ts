import { InputRule } from "@tiptap/core"
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model"
import { currentWordContainsBacktick, oneCharLeafText } from "./markdown-guards"

interface AtomAwareMarkInputRuleConfig {
  openMarker: string
  closeMarker: string
  type: MarkType
  convertAtomsToText?: boolean
  dropMarks?: string[]
}

export function atomAwareMarkInputRule(config: AtomAwareMarkInputRuleConfig): InputRule {
  const { openMarker, closeMarker, type, convertAtomsToText = false, dropMarks = [] } = config

  const openEsc = escapeRegex(openMarker)
  const closeEsc = escapeRegex(closeMarker)

  let contentPattern: string
  const lookbehind = `(?<=^|\\s)`

  if (openMarker.length === 1) {
    const charExclusion = openEsc
    contentPattern = `[^\\s${charExclusion}]|[^\\s${charExclusion}][\\s\\S]*?[^\\s]`
  } else {
    contentPattern = `[^\\s]|[^\\s][\\s\\S]*?[^\\s]`
  }

  const pattern = new RegExp(`${lookbehind}${openEsc}(${contentPattern})${closeEsc}$`)

  return new InputRule({
    find: new RegExp(`${closeEsc}$`),
    handler: ({ state, range }) => {
      const { tr } = state
      const end = range.to
      const $end = state.doc.resolve(end)
      const match = pattern.exec($end.parent.textBetween(0, $end.parentOffset, undefined, oneCharLeafText))
      if (!match) return null

      const start = $end.start() + match.index
      const contentStart = start + openMarker.length
      const contentEnd = end - closeMarker.length
      const openMarks = state.doc.resolve(contentStart).marks()
      if (openMarks.some((mark) => mark.type === type)) return null

      const $openStart = state.doc.resolve(start)
      if (type.name !== "code" && currentWordContainsBacktick($openStart)) {
        return null
      }

      if (convertAtomsToText) {
        const atomNodes: { pos: number; size: number; text: string }[] = []

        state.doc.nodesBetween(contentStart, contentEnd, (node, pos) => {
          if (node.isAtom && node.isInline && !node.isText) {
            const attrs = node.attrs as { slug?: string }
            let text = ""

            if (attrs.slug) {
              let prefix = ""
              if (node.type.name === "mention") {
                prefix = "@"
              } else if (node.type.name === "channelLink") {
                prefix = "#"
              }
              text = `${prefix}${attrs.slug}`
            } else {
              const spec = node.type.spec as {
                leafText?: (n: ProseMirrorNode) => string
              }
              if (spec.leafText) {
                text = spec.leafText(node)
              } else {
                text = node.textContent || ""
              }
            }

            atomNodes.push({ pos, size: node.nodeSize, text })
          }
          return true
        })

        for (let i = atomNodes.length - 1; i >= 0; i--) {
          const { pos, size, text } = atomNodes[i]
          if (text) {
            tr.replaceWith(pos, pos + size, state.schema.text(text))
          } else {
            tr.delete(pos, pos + size)
          }
        }
      }

      const mappedStart = tr.mapping.map(start)
      const mappedContentEnd = tr.mapping.map(contentEnd)

      tr.delete(mappedContentEnd, mappedContentEnd + closeMarker.length)
      tr.delete(mappedStart, mappedStart + openMarker.length)

      const markStart = tr.mapping.map(contentStart)
      const markEnd = tr.mapping.map(contentEnd)

      if (markStart < markEnd) {
        for (const name of dropMarks) {
          const dropped = state.schema.marks[name]
          if (dropped) tr.removeMark(markStart, markEnd, dropped)
        }
        tr.addMark(markStart, markEnd, type.create())
      }

      tr.removeStoredMark(type)
    },
  })
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
