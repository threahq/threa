import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Mapping, StepMap } from "@tiptap/pm/transform"

/**
 * The range two documents differ in, as a mapping. y-prosemirror applies every
 * remote change as one whole-document replace, so the transaction's own mapping
 * would drop every decoration; diffing keeps untouched blocks' decorations.
 */
export function diffRange(
  before: ProseMirrorNode,
  after: ProseMirrorNode
): { from: number; to: number; mapping: Mapping } {
  const start = before.content.findDiffStart(after.content)
  if (start === null) return { from: 0, to: 0, mapping: new Mapping() }
  let { a: endBefore, b: endAfter } = before.content.findDiffEnd(after.content)!
  const overlap = start - Math.min(endBefore, endAfter)
  if (overlap > 0) {
    endBefore += overlap
    endAfter += overlap
  }
  return {
    from: start,
    to: endAfter,
    mapping: new Mapping([new StepMap([start, endBefore - start, endAfter - start])]),
  }
}
