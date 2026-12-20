import type { ReactNode } from "react"
import { EmojiText } from "@/components/workspace-emoji"
import { presentedEmoji } from "@/lib/jumbo-emoji"
import { stripMarkdownToInline } from "@/lib/markdown/strip"

export function extractSearchTerms(searchText: string): string[] {
  const terms: string[] = []
  const phraseRegex = /["“]([^"“”]+)["”]|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = phraseRegex.exec(searchText)) !== null) {
    const term = match[1] !== undefined ? match[1].trim() : bareWord(match[2]!)
    if (term.length >= 2) terms.push(term)
  }
  return terms
}

/** "Pierre's," highlights "Pierre": a bare word drops edge punctuation and a possessive. */
function bareWord(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/['’]s$/iu, "")
}

const SNIPPET_LEAD_CHARS = 32
const SNIPPET_MAX_CHARS = 220

export interface Snippet {
  text: string
  truncatedStart: boolean
}

export function buildSnippet(contentMarkdown: string, terms: string[]): Snippet {
  const text = stripMarkdownToInline(contentMarkdown)
  const firstMatch = findFirstMatch(text, terms)

  let start = 0
  if (firstMatch !== null && firstMatch > SNIPPET_LEAD_CHARS) {
    const rough = firstMatch - SNIPPET_LEAD_CHARS
    const boundary = text.indexOf(" ", rough)
    start = boundary !== -1 && boundary < firstMatch ? boundary + 1 : rough
  }

  return {
    text: text.slice(start, start + SNIPPET_MAX_CHARS),
    truncatedStart: start > 0,
  }
}

function findFirstMatch(text: string, terms: string[]): number | null {
  const lower = text.toLowerCase()
  let first: number | null = null
  for (const term of terms) {
    const index = lower.indexOf(term.toLowerCase())
    if (index !== -1 && (first === null || index < first)) {
      first = index
    }
  }
  return first
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function HighlightedText({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0 || !text) {
    return <EmojiText>{text}</EmojiText>
  }

  const pattern = new RegExp(terms.map(escapeRegExp).join("|"), "gi")
  const emoji = presentedEmoji(text)
  const parts: ReactNode[] = []
  let end = 0
  for (const match of text.matchAll(pattern)) {
    const matchEnd = match.index + match[0].length
    const from = Math.max(end, emoji.find((one) => one.from < match.index && match.index < one.to)?.from ?? match.index)
    const to = emoji.find((one) => one.from < matchEnd && matchEnd < one.to)?.to ?? matchEnd
    if (to <= from) continue
    if (from > end) parts.push(<EmojiText key={end}>{text.slice(end, from)}</EmojiText>)
    parts.push(
      <mark key={from} className="rounded-[2px] bg-primary/20 px-px font-medium text-foreground">
        <EmojiText>{text.slice(from, to)}</EmojiText>
      </mark>
    )
    end = to
  }
  if (end < text.length) parts.push(<EmojiText key={end}>{text.slice(end)}</EmojiText>)
  return <>{parts}</>
}
