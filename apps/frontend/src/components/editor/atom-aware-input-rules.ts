import { InputRule } from "@tiptap/core"
import type { MarkType, Node as ProseMirrorNode } from "@tiptap/pm/model"
import { currentWordContainsBacktick } from "./markdown-guards"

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
    find: pattern,
    handler: ({ state, range, match }) => {
      const { tr } = state

      const content = match[1]

      if (!content) return null

      let start = range.from
      const end = range.to

      if (start < 0 || start >= end) {
        const $end = state.doc.resolve(end)
        const parent = $end.parent
        const parentStart = end - $end.parentOffset

        let foundStart = -1
        let docPos = parentStart
        for (let i = 0; i < parent.childCount && docPos < end; i++) {
          const child = parent.child(i)
          if (child.isText && child.text) {
            const markerIndex = child.text.indexOf(openMarker)
            if (markerIndex !== -1) {
              let lastIndex = -1
              let searchFrom = 0
              while (true) {
                const idx = child.text.indexOf(openMarker, searchFrom)
                if (idx === -1 || docPos + idx >= end - closeMarker.length) break
                lastIndex = idx
                searchFrom = idx + 1
              }
              if (lastIndex !== -1) {
                foundStart = docPos + lastIndex
              }
            }
          }
          docPos += child.nodeSize
        }

        if (foundStart === -1) {
          return null
        }
        start = foundStart
      }

      const contentStart = start + openMarker.length

      let closingCharsInDoc = 0
      try {
        for (let i = 0; i < closeMarker.length; i++) {
          const checkPos = end - 1 - i
          const markerCharIndex = closeMarker.length - 1 - i
          if (checkPos >= 0 && checkPos < state.doc.content.size) {
            const $pos = state.doc.resolve(checkPos)
            const nodeAfter = $pos.nodeAfter
            if (nodeAfter?.isText && nodeAfter.text?.charAt(0) === closeMarker.charAt(markerCharIndex)) {
              closingCharsInDoc++
            } else {
              break
            }
          } else {
            break
          }
        }
      } catch {}

      const contentEnd = end - closingCharsInDoc

      if (start < 0 || contentStart < 0 || contentEnd < 0 || contentEnd <= contentStart) {
        return null
      }
      const pendingChars = closeMarker.length - closingCharsInDoc
      if (end > state.doc.content.size + pendingChars) {
        return null
      }

      const $start = state.doc.resolve(contentStart)
      if ($start.marks().some((m) => m.type === type)) {
        return null
      }

      const $openStart = state.doc.resolve(start)
      if ($openStart.parentOffset > 0) {
        const prev = $openStart.parent.textBetween(
          $openStart.parentOffset - 1,
          $openStart.parentOffset,
          undefined,
          "\ufffc"
        )
        if (prev && !/\s/.test(prev)) {
          return null
        }
      }

      if (type.name !== "code" && currentWordContainsBacktick($openStart)) {
        return null
      }

      if (convertAtomsToText) {
        const searchEnd = end
        const atomNodes: { pos: number; size: number; text: string }[] = []

        state.doc.nodesBetween(contentStart, searchEnd, (node, pos) => {
          const nodeEnd = pos + node.nodeSize
          const isInContentRange = pos < contentEnd && nodeEnd > contentStart

          if (node.isAtom && node.isInline && !node.isText && isInContentRange) {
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

      if (closingCharsInDoc > 0) {
        tr.delete(mappedContentEnd, mappedContentEnd + closingCharsInDoc)
      }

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
