import { rangeText } from "@/lib/range-text"

export function textWithEmoji(node: Node): string {
  const range = document.createRange()
  range.selectNodeContents(node)
  return rangeText(range)
}
