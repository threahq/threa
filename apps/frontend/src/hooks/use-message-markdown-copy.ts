import { useCallback, useRef } from "react"
import { rangeText, selectionText } from "@/lib/range-text"

export function useMessageMarkdownCopy(contentMarkdown: string) {
  const markdownRef = useRef(contentMarkdown)
  markdownRef.current = contentMarkdown
  const cleanupRef = useRef<(() => void) | null>(null)

  return useCallback((node: HTMLDivElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    if (!node) return

    const handler = (event: ClipboardEvent) => {
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0) return
      const range = selection.getRangeAt(0)
      if (!node.contains(range.startContainer) || !node.contains(range.endContainer)) return

      const selected = withoutWhitespace(selectionText(selection, range))
      if (selected.length === 0) return
      const body = node.ownerDocument.createRange()
      body.selectNodeContents(node)
      if (selected !== withoutWhitespace(rangeText(body))) return

      const markdown = markdownRef.current
      if (!markdown) return

      event.clipboardData?.setData("text/plain", markdown)
      event.preventDefault()
    }

    node.addEventListener("copy", handler)
    cleanupRef.current = () => node.removeEventListener("copy", handler)
  }, [])
}

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, "")
}
