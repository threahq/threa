export { stripMarkdown, stripMarkdownKeepingCode, stripMarkdownToInline, resolveEmojiShortcodes } from "@threahq/types"

export function truncateInline(text: string, maxChars: number, ellipsis = "…"): string {
  const points = [...text]
  return points.length > maxChars ? points.slice(0, maxChars).join("") + ellipsis : text
}
