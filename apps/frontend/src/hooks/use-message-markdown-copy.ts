import { useCallback, useRef } from "react"
import { useEmojiLookup } from "@/lib/markdown/emoji-context"
import { resolveEmojiShortcodes } from "@/lib/markdown/strip"
import { rangeText, selectionText } from "@/lib/range-text"

/**
 * Attach a `copy` listener that writes the message's `contentMarkdown`,
 * with each built-in emoji as its character, to the clipboard when the
 * user has selected the whole message body.
 *
 * Native browser copy serialises the rendered text — the rendered output
 * intentionally hides or restyles the markdown links that carry the
 * message's structural references (quote-reply `quote:`, shared-message
 * `shared-message:`, attachment `attachment:`), so a select-all + Ctrl+C
 * loses the reference and paste reconstructs as a flat paragraph.
 *
 * The "Copy as Markdown" context-menu action already writes
 * `contentMarkdown` directly, so this hook only intervenes when the
 * selection text matches the body's rendered text — i.e. the user really
 * did select the whole message. Partial selections fall through to the
 * browser default so copying half a sentence still works as expected.
 *
 * Returns a callback ref (so the listener attaches synchronously when the
 * DOM node mounts/unmounts, avoiding the post-mount-attach gap that a plain
 * `useRef` would have).
 */
export function useMessageMarkdownCopy(contentMarkdown: string) {
  const markdownRef = useRef(contentMarkdown)
  markdownRef.current = contentMarkdown
  const toEmoji = useEmojiLookup()
  const toEmojiRef = useRef(toEmoji)
  toEmojiRef.current = toEmoji
  const cleanupRef = useRef<(() => void) | null>(null)

  return useCallback((node: HTMLDivElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    if (!node) return

    const handler = (event: ClipboardEvent) => {
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0) return
      const range = selection.getRangeAt(0)
      // Bail if the selection escapes the message body — partial cross-message
      // selections are rare and the browser default handles them fine.
      if (!node.contains(range.startContainer) || !node.contains(range.endContainer)) return

      const selected = withoutWhitespace(selectionText(selection, range))
      if (selected.length === 0) return
      const body = node.ownerDocument.createRange()
      body.selectNodeContents(node)
      if (selected !== withoutWhitespace(rangeText(body))) return

      const markdown = markdownRef.current
      if (!markdown) return

      event.clipboardData?.setData("text/plain", withEmojiCharacters(markdown, toEmojiRef.current))
      event.preventDefault()
    }

    node.addEventListener("copy", handler)
    cleanupRef.current = () => node.removeEventListener("copy", handler)
  }, [])
}

/**
 * A fenced block up to its closing line or the end of the text, a code span, a link target with one level of
 * parentheses, and a bare URL. A link target stops at any further `(`, so unclosed `](` cannot make the scan
 * quadratic.
 */
const VERBATIM =
  /^ {0,3}(`{3,}(?=[^`\n]*\n)|~{3,}).*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))|(`+)[\s\S]*?\2|\]\((?:[^()]|\([^()]*\))*\)|https?:\/\/\S+/gm

/**
 * The markdown with each built-in `:shortcode:` as the emoji the message shows, so a paste outside Threa reads the
 * same. Code, link targets and URLs keep their text; a custom emoji has no character and keeps its `:name:`.
 */
function withEmojiCharacters(markdown: string, toEmoji: (shortcode: string) => string | null): string {
  let out = ""
  let last = 0
  for (const match of markdown.matchAll(VERBATIM)) {
    out += resolveEmojiShortcodes(markdown.slice(last, match.index), toEmoji) + match[0]
    last = match.index + match[0].length
  }
  return out + resolveEmojiShortcodes(markdown.slice(last), toEmoji)
}

/** The selection and the DOM disagree on whitespace between blocks, so a whole-message match ignores it. */
function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, "")
}
