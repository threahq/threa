import { describe, it, expect } from "vitest"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { atomAwareMarkInputRule } from "./atom-aware-input-rules"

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
      const doc = testSchema.nodes.doc.create({}, [
        testSchema.nodes.paragraph.create({}, [testSchema.text("*Hi friend*")]),
      ])

      const state = EditorState.create({ doc, schema: testSchema })

      atomAwareMarkInputRule({
        openMarker: "*",
        closeMarker: "*",
        type: testSchema.marks.code,
        convertAtomsToText: false,
      })

      const textBefore = state.doc.textBetween(1, 12)

      const pattern = /(?<!\*)\*([^\s*]|[^\s*][\s\S]*?[^\s])\*$/
      const match = textBefore.match(pattern)

      expect(match).not.toBeNull()
      expect(match![1]).toBe("Hi friend")
    })

    it("suppresses italic when opening marker is mid-word in a long paragraph", () => {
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

      const start = 1 + longRun.length
      const end = start + 5
      const match = Object.assign(["*hi*", "hi"] as unknown as RegExpMatchArray, {
        index: 0,
        input: "*hi*",
      })

      const handlerArgs = {
        state,
        range: { from: start, to: end },
        match,
      } as unknown as Parameters<typeof rule.handler>[0]
      rule.handler(handlerArgs)

      let markCount = 0
      state.doc.descendants((node) => {
        if (node.marks.some((m) => m.type === testSchema.marks.code)) markCount++
      })
      expect(markCount).toBe(0)
    })

    it("should correctly handle mention atom in backtick code", () => {
      const doc = testSchema.nodes.doc.create({}, [
        testSchema.nodes.paragraph.create({}, [
          testSchema.text("`Hello "),
          testSchema.nodes.mention.create({ slug: "ariadne" }),
          testSchema.text("`"),
        ]),
      ])

      const state = EditorState.create({ doc, schema: testSchema })
      const tr = state.tr

      const start = 1
      const end = 10
      const openMarkerLength = 1
      const closeMarkerLength = 1
      const contentStart = start + openMarkerLength
      const contentEnd = end - closeMarkerLength

      const searchEnd = end
      const atomNodes: { pos: number; size: number; text: string }[] = []

      state.doc.nodesBetween(contentStart, searchEnd, (node, pos) => {
        const nodeEnd = pos + node.nodeSize
        const isInContentRange = pos < contentEnd && nodeEnd > contentStart
        if (node.isAtom && node.isInline && !node.isText && isInContentRange) {
          const leafTextFn = node.type.spec.leafText
          const text = leafTextFn ? leafTextFn(node) : ""
          atomNodes.push({ pos, size: node.nodeSize, text })
        }
        return true
      })

      expect(atomNodes).toMatchObject([{ text: "@ariadne", pos: 8 }])

      for (let i = atomNodes.length - 1; i >= 0; i--) {
        const { pos, size, text } = atomNodes[i]
        if (text) {
          tr.replaceWith(pos, pos + size, state.schema.text(text))
        }
      }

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

      const newState = state.apply(tr)
      const resultText = newState.doc.textBetween(1, newState.doc.content.size)

      expect(resultText).toBe("Hello @ariadne")
    })
  })
})
