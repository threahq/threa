export const MAX_ROWS = 800_000

export const MAX_ROW_CHARS = 10_000

export interface TextRows {
  starts: Uint32Array
  widest: number
  truncated: boolean
}

export function indexRows(text: string): TextRows {
  const starts = new Uint32Array(MAX_ROWS)
  let rows = 0
  let widest = 0
  let widestLength = 0
  let start = 0
  let lineEnd = -1
  while (start < text.length && rows < MAX_ROWS) {
    if (lineEnd < start) {
      const newline = text.indexOf("\n", start)
      lineEnd = newline === -1 ? text.length : newline
    }
    const end = rowBreak(text, Math.min(lineEnd, start + MAX_ROW_CHARS))
    if (end - start > widestLength) {
      widest = rows
      widestLength = end - start
    }
    starts[rows++] = start
    start = end === lineEnd ? end + 1 : end
  }
  return { starts: starts.slice(0, rows), widest, truncated: start < text.length }
}

function rowBreak(text: string, end: number): number {
  const splitsPair = (text.charCodeAt(end - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(end) & 0xfc00) === 0xdc00
  return splitsPair ? end - 1 : end
}

export function rowAt(text: string, start: number): string {
  const row = text.slice(start, rowBreak(text, start + MAX_ROW_CHARS))
  const newline = row.indexOf("\n")
  return newline === -1 ? row : row.slice(0, newline)
}
