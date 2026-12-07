/**
 * Browsers stop laying out past a fixed element height: about 17.9 million px in Firefox, 33.5 million in Chromium
 * and WebKit. A row is 19.5 px at the default text size and 22 px at the largest, so this stays under the lowest of
 * them; past it the end of the file could never be scrolled to.
 */
export const MAX_ROWS = 800_000

/**
 * A row is laid out whole however little of it is on screen: a 1 MiB line of minified JSON froze the tab for 1.2 s,
 * and past about 4.6 million characters its end is beyond the widest box a browser lays out. A longer line carries
 * on in the next row.
 */
export const MAX_ROW_CHARS = 10_000

export interface TextRows {
  /** Where each row starts in the text. */
  starts: Uint32Array
  /** Index of the row with the most characters. */
  widest: number
  /** The text runs on past the last row. */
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

/** A row never ends between the two halves of a surrogate pair, which would draw as two broken glyphs. */
function rowBreak(text: string, end: number): number {
  const splitsPair = (text.charCodeAt(end - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(end) & 0xfc00) === 0xdc00
  return splitsPair ? end - 1 : end
}

export function rowAt(text: string, start: number): string {
  const row = text.slice(start, rowBreak(text, start + MAX_ROW_CHARS))
  const newline = row.indexOf("\n")
  return newline === -1 ? row : row.slice(0, newline)
}
