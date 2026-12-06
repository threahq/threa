import { rangeText } from "@/lib/range-text"

/** A node's text as a reader sees it: `textContent` with each drawn emoji read as its text. */
export function textWithEmoji(node: Node): string {
  const range = document.createRange()
  range.selectNodeContents(node)
  return rangeText(range)
}
