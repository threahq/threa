import { describe, it, expect } from "vitest"

/**
 * Test the regex patterns used in atom-aware input rules.
 *
 * Since testing TipTap input rules in jsdom is difficult (DOM events don't
 * properly trigger ProseMirror's input handling), we test the regex patterns
 * directly to ensure correct matching behavior.
 */

// Helper to escape regex special chars (same as in the implementation)
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// Build pattern like the implementation does
function buildPattern(openMarker: string, closeMarker: string): RegExp {
  const openEsc = escapeRegex(openMarker)
  const closeEsc = escapeRegex(closeMarker)

  let contentPattern: string
  const lookbehind = `(?<=^|\\s)`

  if (openMarker.length === 1) {
    const charExclusion = openEsc
    contentPattern = `[^\\s${charExclusion}]|[^\\s${charExclusion}][\\s\\S]*?[^\\s]`
  } else {
    contentPattern = `[^\\s]|[^\\s][\\s\\S]*?[^\\s]`
  }

  return new RegExp(`${lookbehind}${openEsc}(${contentPattern})${closeEsc}$`)
}

describe("Atom-aware input rule patterns", () => {
  describe("bold pattern (**)", () => {
    const pattern = buildPattern("**", "**")

    it("should match **hello**", () => {
      const match = "**hello**".match(pattern)
      expect(match).not.toBeNull()
      expect(match![1]).toBe("hello")
    })

    it("should not match incomplete **hello*", () => {
      const match = "**hello*".match(pattern)
      expect(match).toBeNull()
    })
  })

  describe("italic pattern (*)", () => {
    const pattern = buildPattern("*", "*")

    it("should NOT match **hello** (should be bold, not italic)", () => {
      // The italic pattern should not match bold syntax
      const match = "**hello**".match(pattern)
      expect(match).toBeNull()
    })

    it("should NOT match in word like prefix*hello* (no leading whitespace)", () => {
      // Opening `*` must be preceded by whitespace or start-of-text.
      const match = "prefix*hello*".match(pattern)
      expect(match).toBeNull()
    })
  })

  describe("italic pattern (_)", () => {
    const pattern = buildPattern("_", "_")

    it("should NOT match __hello__ (should be bold, not italic)", () => {
      const match = "__hello__".match(pattern)
      expect(match).toBeNull()
    })

    it("should NOT match f_name_2.py (no leading whitespace)", () => {
      // Opening `_` must be preceded by whitespace or start-of-text.
      const match = "f_name_2.py".match(pattern)
      expect(match).toBeNull()
    })
  })

  describe("strikethrough pattern (~~)", () => {
    const pattern = buildPattern("~~", "~~")

    it("should match ~~hello~~", () => {
      const match = "~~hello~~".match(pattern)
      expect(match).not.toBeNull()
      expect(match![1]).toBe("hello")
    })
  })

  describe("inline code pattern (`)", () => {
    const pattern = buildPattern("`", "`")

    it("should NOT match ``hello`` (double backtick)", () => {
      const match = "``hello``".match(pattern)
      expect(match).toBeNull()
    })
  })
})
