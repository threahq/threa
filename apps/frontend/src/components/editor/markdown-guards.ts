import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model"
import type { EditorState } from "@tiptap/pm/state"

export function oneCharLeafText(leaf: ProseMirrorNode): string {
  return leaf.type.name === "hardBreak" ? "\n" : "\ufffc"
}

export function getParentTextBefore($pos: ResolvedPos): string {
  return $pos.parent.textBetween(0, $pos.parentOffset, undefined, "\ufffc")
}

export function currentWordContainsBacktick($pos: ResolvedPos): boolean {
  const parent = $pos.parent
  const targetOffset = $pos.parentOffset
  if (targetOffset <= 0) return false

  let childIndex = parent.childCount - 1
  let childStart = parent.content.size
  for (let i = parent.childCount - 1; i >= 0; i--) {
    const child = parent.child(i)
    childStart -= child.nodeSize
    if (childStart < targetOffset) {
      childIndex = i
      break
    }
  }

  let offsetInChild = targetOffset - childStart

  for (let i = childIndex; i >= 0; i--) {
    const child = parent.child(i)
    if (child.isText && child.text) {
      for (let j = offsetInChild - 1; j >= 0; j--) {
        const code = child.text.charCodeAt(j)
        if (isWordBreakCharCode(code)) return false
        if (code === 0x60) return true
      }
    } else if (child.type.name === "hardBreak") {
      return false
    }

    if (i > 0) offsetInChild = parent.child(i - 1).nodeSize
  }

  return false
}

function isWordBreakCharCode(code: number): boolean {
  if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) return true
  return code > 0x7f && /\s/.test(String.fromCharCode(code))
}

export function isInBacktickWord(state: EditorState, pos: number): boolean {
  if (pos < 0 || pos > state.doc.content.size) return false
  try {
    return currentWordContainsBacktick(state.doc.resolve(pos))
  } catch {
    return false
  }
}
