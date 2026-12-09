import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Mapping, StepMap } from "@tiptap/pm/transform"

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
