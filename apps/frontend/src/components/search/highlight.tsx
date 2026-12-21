import type { ReactNode } from "react"
import { EmojiText } from "@/components/workspace-emoji"
import { presentedEmoji } from "@/lib/jumbo-emoji"
import { stripMarkdownToInline } from "@/lib/markdown/strip"

export function extractSearchTerms(searchText: string): string[] {
  const terms: string[] = []
  const phraseRegex = /["“]([^"“”]+)["”]|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = phraseRegex.exec(searchText)) !== null) {
    const term = (match[1] ?? match[2]).trim()
    if (term.length >= 2) terms.push(term)
  }
  return terms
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
  return terms.length === 0 ? null : (highlightPattern(terms).exec(text)?.index ?? null)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}]"
const STARTS_WITH_WORD_CHAR = /^[\p{L}\p{M}\p{N}]/u
const UNSPACED_SCRIPT =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

function bareWord(term: string): string {
  return term.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "").replace(/['’]s$/iu, "")
}

function wordPattern(word: string, wholeWord: boolean): string {
  const escaped = escapeRegExp(word)
  if (!STARTS_WITH_WORD_CHAR.test(word) || UNSPACED_SCRIPT.test(word)) return escaped
  return `(?<!${WORD_CHAR})${escaped}${wholeWord ? `(?!${WORD_CHAR})` : ""}`
}

function highlightPattern(terms: string[], matchAnywhere = false): RegExp {
  const variants = terms.flatMap((term) => {
    const bare = bareWord(term)
    const typed = matchAnywhere ? escapeRegExp(term) : wordPattern(term, false)
    return bare && bare !== term ? [typed, wordPattern(bare, true)] : [typed]
  })
  return new RegExp(variants.join("|"), "giu")
}

export function HighlightedText({
  text,
  terms,
  matchAnywhere = false,
}: {
  text: string
  terms: string[]
  matchAnywhere?: boolean
}) {
  if (terms.length === 0 || !text) {
    return <EmojiText>{text}</EmojiText>
  }

  const pattern = highlightPattern(terms, matchAnywhere)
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
      <mark key={from} className="rounded-inline bg-primary/20 px-px font-medium text-foreground">
        <EmojiText>{text.slice(from, to)}</EmojiText>
      </mark>
    )
    end = to
  }
  if (end < text.length) parts.push(<EmojiText key={end}>{text.slice(end)}</EmojiText>)
  return <>{parts}</>
}
