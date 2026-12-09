const EMOJI_ATTRIBUTE = "data-emoji"
const DRAWN_EMOJI = `[${EMOJI_ATTRIBUTE}]`
const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,tr,div,br"
const CELL = "td,th"

export function emojiMark(text: string): Record<typeof EMOJI_ATTRIBUTE, string> {
  return { [EMOJI_ATTRIBUTE]: text }
}

function replaceEmoji(fragment: DocumentFragment): void {
  for (const element of fragment.querySelectorAll(DRAWN_EMOJI)) {
    element.replaceWith(element.getAttribute(EMOJI_ATTRIBUTE)!)
  }
}

export function rangeText(range: Range): string {
  const fragment = range.cloneContents()
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}

export function selectionText(selection: Selection, range: Range): string {
  const fragment = range.cloneContents()
  if (!fragment.querySelector(DRAWN_EMOJI)) return selection.toString()
  for (const block of fragment.querySelectorAll(BLOCK)) block.after("\n")
  for (const cell of fragment.querySelectorAll(CELL)) cell.after("\t")
  replaceEmoji(fragment)
  return fragment.textContent ?? ""
}
