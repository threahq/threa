import { describe, expect, it } from "vitest"
import { MAX_ROWS, MAX_ROW_CHARS, indexRows, rowAt } from "./text-rows"

function rowsOf(text: string): string[] {
  return Array.from(indexRows(text).starts, (start) => rowAt(text, start))
}

describe("indexRows", () => {
  it.each([
    ["no text", "", []],
    ["one line", "alpha", ["alpha"]],
    ["a final newline, which ends the last line and starts no new one", "alpha\nbeta\n", ["alpha", "beta"]],
    ["empty lines, kept in place", "alpha\n\nbeta\n\n", ["alpha", "", "beta", ""]],
    ["a lone newline", "\n", [""]],
    ["windows line ends, the carriage return staying on its line", "alpha\r\nbeta", ["alpha\r", "beta"]],
  ])("should split %s the way a pre lays it out", (_case, text, rows) => {
    expect({ rows: rowsOf(text), truncated: indexRows(text).truncated }).toEqual({ rows, truncated: false })
  })

  it("should carry a line longer than a row on in the next rows, losing nothing", () => {
    const long = "x".repeat(MAX_ROW_CHARS) + "y".repeat(MAX_ROW_CHARS) + "z".repeat(25)
    expect(rowsOf(`short\n${long}\nnext`)).toEqual([
      "short",
      "x".repeat(MAX_ROW_CHARS),
      "y".repeat(MAX_ROW_CHARS),
      "z".repeat(25),
      "next",
    ])
  })

  it("should keep an emoji whole when it falls on the end of a row", () => {
    const head = "x".repeat(MAX_ROW_CHARS - 1)
    expect(rowsOf(`${head}😀tail`)).toEqual([head, "😀tail"])
  })

  it("should end a line exactly one row long without an empty row after it", () => {
    expect(rowsOf(`${"x".repeat(MAX_ROW_CHARS)}\nnext`)).toEqual(["x".repeat(MAX_ROW_CHARS), "next"])
  })

  it("should name the row with the most characters", () => {
    expect(indexRows("ab\nabcdef\nabc").widest).toBe(1)
  })

  it("should stop at the last row the browser can scroll to, and say the text runs on", () => {
    const { starts, truncated } = indexRows("x\n".repeat(MAX_ROWS + 5))
    expect({ rows: starts.length, lastStart: starts[starts.length - 1], truncated }).toEqual({
      rows: MAX_ROWS,
      lastStart: (MAX_ROWS - 1) * 2,
      truncated: true,
    })
  })

  it("should not call a text that ends on its last row truncated", () => {
    expect(indexRows("x\n".repeat(MAX_ROWS)).truncated).toBe(false)
  })
})
