import { normalizeRange, parseMarkdown, resolveSelectionRange } from "@threahq/prosemirror"
import type { ContentRange, JSONContent } from "@threahq/types"

import { deriveContentMarkdown } from "../content"

export function docToPlainText(node: JSONContent): string {
  const parts: string[] = []
  const walk = (n: JSONContent): void => {
    if (n.type === "text") {
      parts.push(n.text ?? "")
      return
    }
    if (n.content) {
      for (const child of n.content) walk(child)
    }
    parts.push(" ")
  }
  walk(node)
  return parts.join("")
}

export function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function locateSnippetRange(pinnedDoc: JSONContent, snippet: unknown): { range: ContentRange | null } | null {
  if (typeof snippet !== "string") return { range: null }
  const wanted = normalizeText(docToPlainText(parseMarkdown(snippet)))
  if (wanted.length === 0) return { range: null }
  if (wanted === normalizeText(docToPlainText(pinnedDoc))) return { range: null }
  if (normalizeText(snippet) === normalizeText(deriveContentMarkdown(pinnedDoc))) return { range: null }

  const located = resolveSelectionRange(pinnedDoc, { text: wanted })
  if (!located) return null
  return { range: normalizeRange(pinnedDoc, located) }
}
