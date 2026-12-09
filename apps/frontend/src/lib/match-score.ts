import { foldSeparators, fuzzyQuality, isWordEnd, isWordStart, typoBudget, typoDistance } from "@/lib/fuzzy"

const EXACT = 0
const NORM_EXACT = 1
const PREFIX_WHOLE_WORD = 2
const WORD_WHOLE_WORD = 3
const PREFIX_MID_WORD = 4
const NORM_PREFIX = 5
const WORD_MID_WORD = 6
const ANYWHERE = 7
const NORM_ANYWHERE = 8

const WHOLE_WORD_KINDS = 4
const PARTIAL_KINDS = 5
const PARTIAL_BAND = WHOLE_WORD_KINDS * 2

const LABEL_FUZZY_TIER = 18
const KEYWORD_FUZZY_TIER = 19
const LABEL_TYPO_TIER = 20
const KEYWORD_TYPO_TIER = 21

export function matchBand(score: number): number {
  if (score < PARTIAL_BAND) return 0
  if (score < LABEL_FUZZY_TIER) return 1
  if (score < KEYWORD_TYPO_TIER + 1) return 2
  return 3
}

export function isToleranceMatch(score: number): boolean {
  return matchBand(score) === 2
}

function tierFor(kind: number, isKeyword: boolean): number {
  if (kind === Infinity) return Infinity
  if (kind < WHOLE_WORD_KINDS) return kind + (isKeyword ? WHOLE_WORD_KINDS : 0)
  return PARTIAL_BAND + (kind - WHOLE_WORD_KINDS) + (isKeyword ? PARTIAL_KINDS : 0)
}

const FUZZY_MIN_QUALITY = 0.7

interface ParsedQuery {
  text: string
  normalized: string
  literal: boolean
}

function parseQuery(raw: string): ParsedQuery {
  const trimmed = raw.trim()
  const literal = trimmed.startsWith('"')
  const unquoted = literal ? trimmed.replace(/^"/, "").replace(/"$/, "") : trimmed
  const text = unquoted.trim().toLowerCase()
  return { text, normalized: literal ? "" : foldSeparators(text), literal }
}

function occurrenceKind(haystack: string, needle: string): number {
  let best = Infinity
  if (haystack.startsWith(needle)) {
    if (isWordEnd(haystack, needle.length)) return PREFIX_WHOLE_WORD
    best = PREFIX_MID_WORD
  }
  for (let at = 1; at < haystack.length; at++) {
    if (!isWordStart(haystack, at) || !haystack.startsWith(needle, at)) continue
    if (isWordEnd(haystack, at + needle.length)) return WORD_WHOLE_WORD
    if (WORD_MID_WORD < best) best = WORD_MID_WORD
  }
  if (best !== Infinity) return best
  return haystack.includes(needle) ? ANYWHERE : Infinity
}

function matchKind(text: string, query: ParsedQuery): number {
  const lower = text.toLowerCase()
  if (lower === query.text) return EXACT
  const norm = query.normalized ? foldSeparators(lower) : ""
  if (norm && norm === query.normalized) return NORM_EXACT

  const raw = occurrenceKind(lower, query.text)
  if (raw === PREFIX_WHOLE_WORD || !norm) return raw
  if (norm.startsWith(query.normalized)) return Math.min(raw, NORM_PREFIX)
  if (norm.includes(query.normalized)) return Math.min(raw, NORM_ANYWHERE)
  return raw
}

function bestKind(texts: readonly string[], query: ParsedQuery): number {
  let best = Infinity
  for (const text of texts) {
    const kind = matchKind(text, query)
    if (kind < best) best = kind
    if (best === EXACT) break
  }
  return best
}

function bestFuzzy(texts: readonly string[], normQuery: string): number {
  let best = 0
  for (const text of texts) {
    const quality = fuzzyQuality(normQuery, text)
    if (quality > best) best = quality
  }
  return best >= FUZZY_MIN_QUALITY ? best : 0
}

function bestTypoDistance(texts: readonly string[], query: string, budget: number): number {
  let best = budget + 1
  for (const text of texts) {
    const distance = typoDistance(query, text, budget)
    if (distance < best) best = distance
    if (best === 0) break
  }
  return best
}

export function scoreMatch(query: string, labels: readonly string[], keywords: readonly string[] = []): number {
  const parsed = parseQuery(query)
  if (!parsed.text) return 0

  const labelKind = bestKind(labels, parsed)
  if (labelKind === EXACT) return 0
  const keywordKind = bestKind(keywords, parsed)
  const best = Math.min(tierFor(labelKind, false), tierFor(keywordKind, true))
  if (best !== Infinity) return best
  if (parsed.literal || !parsed.normalized) return Infinity

  const labelQuality = bestFuzzy(labels, parsed.normalized)
  if (labelQuality > 0) return LABEL_FUZZY_TIER + (1 - labelQuality)
  const keywordQuality = bestFuzzy(keywords, parsed.normalized)
  if (keywordQuality > 0) return KEYWORD_FUZZY_TIER + (1 - keywordQuality)

  const budget = typoBudget(parsed.text.length)
  if (budget <= 0) return Infinity
  const labelDistance = bestTypoDistance(labels, parsed.text, budget)
  if (labelDistance <= budget) return LABEL_TYPO_TIER + labelDistance / (budget + 1)
  const keywordDistance = bestTypoDistance(keywords, parsed.text, budget)
  if (keywordDistance <= budget) return KEYWORD_TYPO_TIER + keywordDistance / (budget + 1)
  return Infinity
}

export function rankMatches<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => { labels: readonly string[]; keywords?: readonly string[] }
): T[] {
  return rankMatchesScored(items, query, getText).map((entry) => entry.item)
}

export function rankMatchesScored<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => { labels: readonly string[]; keywords?: readonly string[] }
): { item: T; score: number }[] {
  if (!query.trim()) return items.map((item) => ({ item, score: 0 }))
  return items
    .map((item) => {
      const { labels, keywords } = getText(item)
      return { item, score: scoreMatch(query, labels, keywords) }
    })
    .filter((entry) => entry.score !== Infinity)
    .sort((a, b) => a.score - b.score)
}
