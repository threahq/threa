import { describe, expect, it } from "bun:test"
import { extractMath, scanMathSpans, splitMathTokens, type MathPart } from "./math"

/** What the renderer sees: literal text runs and the math lifted out of them. */
function parts(markdown: string): MathPart[] {
  const extracted = extractMath(markdown)
  return splitMathTokens(extracted) ?? [{ text: extracted }]
}

describe("extractMath", () => {
  it("lifts display math out of backslash delimiters", () => {
    expect(parts("Solve \\[ x^2 + 1 = 0 \\] now")).toEqual([
      { text: "Solve " },
      { tex: "x^2 + 1 = 0", display: true },
      { text: " now" },
    ])
  })

  it("keeps TeX escapes CommonMark would eat", () => {
    expect(parts("\\[ \\{x\\} \\\\ 50\\% \\_i \\]")).toEqual([{ tex: "\\{x\\} \\\\ 50\\% \\_i", display: true }])
  })

  describe("leaves prose alone", () => {
    it.each([
      ["two prices", "It costs $5 and $10 total"],
      ["thousands separators", "Revenue went from $1,000 to $2,000"],
      ["a range", "Somewhere between $50-$60 each"],
      ["one price", "That will be $42"],
      ["an env var", "Set $PATH before running"],
      ["spaced dollars", "The $ sign and another $ sign"],
      ["an escaped bracket", "See \\[1\\] for details"],
      ["an unclosed delimiter", "Half an equation $x + 1"],
      ["a glued opener", "cost$5 and x$y$"],
      ["a paragraph break", "$a\n\nb$"],
    ])("%s", (_name, markdown) => {
      expect(extractMath(markdown)).toBe(markdown)
    })
  })

  describe("leaves protected regions alone", () => {
    it.each([
      ["a fenced block", "```\n\\[ x \\]\n$y$\n```\n"],
      ["a tilde fence", "~~~\n\\( x \\)\n~~~\n"],
      ["a code span", "Type `\\[ x \\]` to start"],
      ["an unterminated fence", "```\n\\[ x \\]\n"],
      ["a link destination", "See [docs](https://x.test/a$b) and [more](https://y.test/c$d)"],
      ["bare autolinked URLs", "https://x.test/a$b then https://y.test/c$d"],
    ])("%s", (_name, markdown) => {
      expect(extractMath(markdown)).toBe(markdown)
    })
  })

  it("separates a price from real math in the same sentence", () => {
    expect(parts("The price is $5, so $p = 5$.")).toEqual([
      { text: "The price is $5, so " },
      { tex: "p = 5", display: false },
      { text: "." },
    ])
  })
})

describe("scanMathSpans", () => {
  it("rejects what the extractor rejects", () => {
    expect(scanMathSpans("costs $5 and $10 total")).toEqual([])
    expect(scanMathSpans("$PATH is $unset")).toEqual([])
    expect(scanMathSpans("half typed $\\frac{")).toEqual([])
  })
})
