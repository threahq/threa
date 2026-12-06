const EMOJI_ATTRIBUTE = "data-emoji"
/** Selects every element drawn in place of emoji text. */
export const DRAWN_EMOJI = `[${EMOJI_ATTRIBUTE}]`
const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,tr,div,br"
const CELL = "td,th"

/** Marks an element drawn in place of emoji text, so text read from the DOM keeps that text. */
export function emojiMark(text: string): Record<typeof EMOJI_ATTRIBUTE, string> {
  return { [EMOJI_ATTRIBUTE]: text }
}

function replaceEmoji(fragment: DocumentFragment): void {
  for (const element of fragment.querySelectorAll(DRAWN_EMOJI)) {
    element.replaceWith(element.getAttribute(EMOJI_ATTRIBUTE)!)
  }
}

/** `Range.toString()` with each emoji element read as its text. */
export function rangeText(range: Range): string {
  const fragment = range.cloneContents()
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}

/**
 * What the reader selected. `Selection.toString()` drops emoji drawn as elements, so a
 * range holding one is read from its nodes instead, each block ending a line.
 */
export function selectionText(selection: Selection, range: Range): string {
  const fragment = range.cloneContents()
  if (!fragment.querySelector(DRAWN_EMOJI)) return selection.toString()
  for (const block of fragment.querySelectorAll(BLOCK)) block.after("\n")
  for (const cell of fragment.querySelectorAll(CELL)) cell.after("\t")
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}
