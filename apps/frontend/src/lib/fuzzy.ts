const FOLDED_SEPARATORS = /[\s_-]+/g

function isSeparatorCode(code: number): boolean {
  return code === 32 || code === 95 || code === 45 || code === 58 || (code >= 9 && code <= 13) || code === 0xa0
}

export function foldForSearch(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
}

export function foldSeparators(text: string): string {
  return text.replace(FOLDED_SEPARATORS, "")
}

export function isWordStart(text: string, index: number): boolean {
  return index === 0 || isSeparatorCode(text.charCodeAt(index - 1))
}

export function isWordEnd(text: string, index: number): boolean {
  return index === text.length || isSeparatorCode(text.charCodeAt(index))
}

function isSubsequence(query: string, lowerText: string): boolean {
  let at = 0
  for (let i = 0; i < lowerText.length && at < query.length; i++) {
    if (lowerText[i] === query[at]) at++
  }
  return at === query.length
}

export function fuzzyQuality(query: string, text: string): number {
  const m = query.length
  const n = text.length
  if (m === 0 || m > n) return 0
  const lower = text.toLowerCase()
  if (!isSubsequence(query, lower)) return 0

  let endAt: number[] = new Array(n).fill(-1)
  for (let i = 0; i < m; i++) {
    const qc = query[i]
    const next: number[] = new Array(n).fill(-1)
    let bestBefore = -1
    for (let j = 0; j < n; j++) {
      if (i > 0 && j > 0 && endAt[j - 1] > bestBefore) bestBefore = endAt[j - 1]
      if (lower[j] !== qc) continue
      const bonus = isWordStart(lower, j) ? 1 : 0
      if (i === 0) {
        next[j] = 1 + bonus
        continue
      }
      const contiguous = j > 0 && endAt[j - 1] >= 0 ? endAt[j - 1] + 2 : -1
      const gapped = bestBefore >= 0 ? bestBefore + 1 + bonus : -1
      next[j] = Math.max(contiguous, gapped)
    }
    endAt = next
  }

  let best = -1
  for (const score of endAt) {
    if (score > best) best = score
  }
  return best > 0 ? best / (2 * m) : 0
}

export function typoBudget(queryLength: number): number {
  if (queryLength < 4) return 0
  if (queryLength < 8) return 1
  return 2
}

export function withinTypoBudget(query: string, text: string): boolean {
  const budget = typoBudget(query.length)
  return typoDistance(query, text, budget) <= budget
}

export const WORD_MATCH = { exact: 1, prefix: 0.8, typo: 0.6, infix: 0.5 } as const

export function wordMatchQuality(word: string, words: readonly string[]): number {
  let best = 0
  for (const candidate of words) {
    if (candidate === word) return WORD_MATCH.exact
    if (candidate.startsWith(word)) best = WORD_MATCH.prefix
    else if (best < WORD_MATCH.infix && word.length >= 4 && candidate.includes(word)) best = WORD_MATCH.infix
  }
  if (best < WORD_MATCH.typo && words.some((candidate) => withinTypoBudget(word, candidate))) return WORD_MATCH.typo
  return best
}

function characterMask(text: string, from: number, to: number): number {
  let mask = 0
  for (let i = from; i < to; i++) {
    const code = text.charCodeAt(i) - 97
    mask |= code >= 0 && code < 26 ? 1 << code : 1 << 26
  }
  return mask
}

const dpRows: Int32Array[] = [new Int32Array(64), new Int32Array(64), new Int32Array(64)]

function rowBuffer(index: number, length: number): Int32Array {
  if (dpRows[index].length < length) dpRows[index] = new Int32Array(length)
  return dpRows[index]
}

function popcount(bits: number): number {
  let n = bits - ((bits >> 1) & 0x55555555)
  n = (n & 0x33333333) + ((n >> 2) & 0x33333333)
  n = (n + (n >> 4)) & 0x0f0f0f0f
  return (n * 0x01010101) >> 24
}

function damerauLevenshtein(a: string, b: string, from: number, to: number, budget: number, aMask: number): number {
  const m = a.length
  const n = to - from
  if (Math.abs(m - n) > budget) return budget + 1
  if (m === 0) return n
  if (n === 0) return m
  if (popcount(aMask & ~characterMask(b, from, to)) > budget) return budget + 1

  let beforePrev = rowBuffer(0, n + 1)
  let prev = rowBuffer(1, n + 1)
  let row = rowBuffer(2, n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j

  for (let i = 1; i <= m; i++) {
    row[0] = i
    let rowMin = i
    for (let j = 1; j <= n; j++) {
      const bj = b[from + j - 1]
      const cost = a[i - 1] === bj ? 0 : 1
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[from + j - 2] && a[i - 2] === bj) {
        value = Math.min(value, beforePrev[j - 2] + 1)
      }
      row[j] = value
      if (value < rowMin) rowMin = value
    }
    if (rowMin > budget) return budget + 1
    const spent = beforePrev
    beforePrev = prev
    prev = row
    row = spent
  }
  return prev[n]
}

export function typoDistance(query: string, text: string, budget: number): number {
  if (budget <= 0 || !query) return budget + 1
  const lower = text.toLowerCase()
  const queryMask = characterMask(query, 0, query.length)
  let best = damerauLevenshtein(query, lower, 0, lower.length, budget, queryMask)
  if (best === 0) return 0
  for (let start = 0; start < lower.length; ) {
    if (isSeparatorCode(lower.charCodeAt(start))) {
      start++
      continue
    }
    let end = start + 1
    while (end < lower.length && !isSeparatorCode(lower.charCodeAt(end))) end++
    const distance = damerauLevenshtein(query, lower, start, end, budget, queryMask)
    if (distance < best) best = distance
    if (best === 0) return 0
    start = end + 1
  }
  return best
}
