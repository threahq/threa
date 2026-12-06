const EMOJI_ATTRIBUTE = "data-emoji"
const EMOJI = `[${EMOJI_ATTRIBUTE}]`
const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,tr,div,br"

/** Marks an element drawn in place of emoji text, so text read from the DOM keeps that text. */
export function emojiMark(text: string): Record<typeof EMOJI_ATTRIBUTE, string> {
  return { [EMOJI_ATTRIBUTE]: text }
}

function replaceEmoji(fragment: DocumentFragment): void {
  for (const element of fragment.querySelectorAll(EMOJI)) element.replaceWith(element.getAttribute(EMOJI_ATTRIBUTE)!)
}

/** `Range.toString()` with each emoji element read as its text. */
export function rangeText(range: Range): string {
  const fragment = range.cloneContents()
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}

/** The range's contents with each emoji element replaced by its text; null when it holds none. */
export function emojiTextContents(range: Range): DocumentFragment | null {
  const fragment = range.cloneContents()
  if (!fragment.querySelector(EMOJI)) return null
  replaceEmoji(fragment)
  return fragment
}

/**
 * What the reader selected. `Selection.toString()` drops emoji drawn as elements, so a
 * range holding one is read from its nodes instead, each block ending a line.
 */
export function selectionText(selection: Selection, range: Range): string {
  const fragment = range.cloneContents()
  if (!fragment.querySelector(EMOJI)) return selection.toString()
  for (const block of fragment.querySelectorAll(BLOCK)) block.after("\n")
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}
