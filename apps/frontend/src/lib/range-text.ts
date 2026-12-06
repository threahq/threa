const EMOJI_IMAGE_ATTRIBUTE = "data-emoji"
const EMOJI_IMAGE = `img[${EMOJI_IMAGE_ATTRIBUTE}]`
const BLOCK = "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,tr,div,br"

/** Marks an `<img>` that stands in for an emoji character, so text read from the DOM keeps the character. */
export const emojiImageMark = { [EMOJI_IMAGE_ATTRIBUTE]: "" }

function fragmentText(fragment: DocumentFragment): string {
  for (const image of fragment.querySelectorAll<HTMLImageElement>(EMOJI_IMAGE)) image.replaceWith(image.alt)
  return fragment.textContent ?? ""
}

/** `Range.toString()` with each emoji image read as its `alt`. */
export function rangeText(range: Range): string {
  return fragmentText(range.cloneContents())
}

/**
 * What the reader selected. `Selection.toString()` drops emoji drawn as images, so a
 * range holding one is read from its nodes instead, each block ending a line.
 */
export function selectionText(selection: Selection, range: Range): string {
  const fragment = range.cloneContents()
  if (!fragment.querySelector(EMOJI_IMAGE)) return selection.toString()
  for (const block of fragment.querySelectorAll(BLOCK)) block.after("\n")
  return fragmentText(fragment)
}
