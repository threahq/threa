import { emojiTextContents, selectionText } from "@/lib/range-text"

function copyEmojiAsText(event: ClipboardEvent): void {
  if (event.defaultPrevented || !event.clipboardData) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const contents = emojiTextContents(range)
  if (!contents) return
  const html = document.createElement("div")
  html.append(contents)
  event.clipboardData.setData("text/plain", selectionText(selection, range))
  event.clipboardData.setData("text/html", html.innerHTML)
  event.preventDefault()
}

/** Emoji drawn as elements copy as their text; the browser's own copy would drop them. */
export function installEmojiCopy(): () => void {
  document.addEventListener("copy", copyEmojiAsText)
  return () => document.removeEventListener("copy", copyEmojiAsText)
}
