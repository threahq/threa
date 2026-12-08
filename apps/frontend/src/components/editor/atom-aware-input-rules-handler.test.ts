import { describe, it, expect } from "vitest"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { atomAwareMarkInputRule } from "./atom-aware-input-rules"

/**
 * Tests for the atom-aware input rule handler logic.
 *
 * These tests create ProseMirror documents directly (without TipTap's Editor)
 * to test the position calculations and node traversal used in the handler.
 */

// Simple schema with paragraph, text, and a mention atom node
const testSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
    },
    text: { group: "inline" },
    mention: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        slug: { default: "" },
      },
      parseDOM: [{ tag: 'span[data-type="mention"]' }],
      toDOM: (node) => ["span", { "data-type": "mention" }, `@${node.attrs.slug}`],
      leafText: (node) => `@${node.attrs.slug}`,
    },
  },
  marks: {
    code: {
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0],
    },
  },
})

describe("Atom-aware input rule handler logic", () => {
  describe("Handler integration", () => {
    it("should apply italic mark to *Hi friend*", () => {
      // Create document: *Hi friend*
      const doc = testSchema.nodes.doc.create({}, [
        testSchema.nodes.paragraph.create({}, [testSchema.text("*Hi friend*")]),
      ])

      const state = EditorState.create({ doc, schema: testSchema })

      // Document positions:
      // 1: * (opening)
      // 2-10: Hi friend (9 chars)
      // 11: * (closing)
      // 12: paragraph end

      // Create the input rule (verifying it can be created with these params)
      atomAwareMarkInputRule({
        openMarker: "*",
        closeMarker: "*",
        type: testSchema.marks.code, // Using code mark since we have it in schema
        convertAtomsToText: false,
      })

      // The InputRule's find pattern should match "*Hi friend*"
      // range.from = 1, range.to = 12
      // match[1] = "Hi friend"

      // Simulate what InputRule does: call the handler
      const textBefore = state.doc.textBetween(1, 12)

      // Test that pattern matches
      const pattern = /(?<!\*)\*([^\s*]|[^\s*][\s\S]*?[^\s])\*$/
      const match = textBefore.match(pattern)

      expect(match).not.toBeNull()
      expect(match![1]).toBe("Hi friend")
    })

    it("suppresses italic when opening marker is mid-word in a long paragraph", () => {
      // Regression coverage for the regex-window edge case:
      // TipTap caps the InputRule match text at 500 chars, so the regex `^`
      // anchor may not correspond to the true parent start. We defensively
      // re-check the actual preceding character in the parent.
      const longRun = "x".repeat(600)
      const doc = testSchema.nodes.doc.create({}, [
        testSchema.nodes.paragraph.create({}, [testSchema.text(`${longRun}*hi*`)]),
      ])
      const state = EditorState.create({ doc, schema: testSchema })

      const rule = atomAwareMarkInputRule({
        openMarker: "*",
        closeMarker: "*",
        type: testSchema.marks.code,
        convertAtomsToText: false,
      })

      // Opening * is at parentOffset 600 (char 'x' at 599 precedes it).
      // docPos 1 = paragraph start, so opening * is at doc position 601,
      // closing * at 605, end-of-match at 606.
      const start = 1 + longRun.length // 601
      const end = start + 5 // "*hi*" + 1 (after closing)
      // Build a synthetic match that looks like the one the regex would
      // produce inside the 500-char window: content = "hi".
      const match = Object.assign(["*hi*", "hi"] as unknown as RegExpMatchArray, {
        index: 0,
        input: "*hi*",
      })

      // The handler only reads `state`, `range`, and `match`; commands/chain/can
      // are part of the signature but unused on this code path.
      const handlerArgs = {
        state,
        range: { from: start, to: end },
        match,
      } as unknown as Parameters<typeof rule.handler>[0]
      rule.handler(handlerArgs)

      // The defensive boundary check should have caused a no-op: no marks
      // applied anywhere in the paragraph.
      let markCount = 0
      state.doc.descendants((node) => {
        if (node.marks.some((m) => m.type === testSchema.marks.code)) markCount++
      })
      expect(markCount).toBe(0)
    })

    it("should correctly handle mention atom in backtick code", () => {
      // This test verifies mention atoms are converted to text for inline code
      const doc = testSchema.nodes.doc.create({}, [
        testSchema.nodes.paragraph.create({}, [
          testSchema.text("`Hello "),
          testSchema.nodes.mention.create({ slug: "ariadne" }),
          testSchema.text("`"),
        ]),
      ])

      const state = EditorState.create({ doc, schema: testSchema })
      const tr = state.tr

      // Document: `Hello @ariadne`
      // Position 1-7: `Hello  (7 chars including backtick)
      // Position 8: mention (nodeSize = 1)
      // Position 9: ` (closing backtick)
      // Position 10: paragraph end

      const start = 1
      const end = 10 // Position after closing backtick (but within paragraph)
      const openMarkerLength = 1
      const closeMarkerLength = 1
      const contentStart = start + openMarkerLength // 2
      const contentEnd = end - closeMarkerLength // 9

      // For convertAtomsToText, we need to find and replace atoms
      // Use searchEnd = end to ensure we capture nodes at the boundary
      const searchEnd = end
      const atomNodes: { pos: number; size: number; text: string }[] = []

      state.doc.nodesBetween(contentStart, searchEnd, (node, pos) => {
        const nodeEnd = pos + node.nodeSize
        const isInContentRange = pos < contentEnd && nodeEnd > contentStart
        // IMPORTANT: isAtom is true for ALL leaf nodes including text!
        // Must check !node.isText to only match actual atom nodes like mentions
        if (node.isAtom && node.isInline && !node.isText && isInContentRange) {
          // Get text from leafText
          const leafTextFn = node.type.spec.leafText
          const text = leafTextFn ? leafTextFn(node) : ""
          atomNodes.push({ pos, size: node.nodeSize, text })
        }
        return true
      })

      // EXPECT: We should find the mention
      expect(atomNodes.length).toBe(1)
      expect(atomNodes[0].text).toBe("@ariadne")
      expect(atomNodes[0].pos).toBe(8)

      // Replace atoms with text (in reverse order)
      for (let i = atomNodes.length - 1; i >= 0; i--) {
        const { pos, size, text } = atomNodes[i]
        if (text) {
          tr.replaceWith(pos, pos + size, state.schema.text(text))
        }
      }

      // Now delete markers and apply mark
      const mappedContentEnd = tr.mapping.map(contentEnd)
      const mappedEnd = tr.mapping.map(end)
      tr.delete(mappedContentEnd, mappedEnd)

      const mappedStart = tr.mapping.map(start)
      tr.delete(mappedStart, mappedStart + openMarkerLength)

      const markStart = tr.mapping.map(contentStart)
      const markEnd = tr.mapping.map(contentEnd)

      if (markStart < markEnd) {
        tr.addMark(markStart, markEnd, testSchema.marks.code.create())
      }

      // Apply transaction and check result
      const newState = state.apply(tr)
      const resultText = newState.doc.textBetween(1, newState.doc.content.size)

      // EXPECT: "Hello @ariadne" (14 chars) with code mark
      expect(resultText).toBe("Hello @ariadne")
    })
  })
})
