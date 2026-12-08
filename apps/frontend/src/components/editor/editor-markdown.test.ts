import { describe, it, expect } from "vitest"
import type { JSONContent } from "@tiptap/react"
import { serializeToMarkdown, parseMarkdown } from "./editor-markdown"

describe("editor-markdown", () => {
  describe("parseMarkdown", () => {
    describe("inline formatting", () => {
      it("should distinguish between bold and italic asterisks", () => {
        const boldResult = parseMarkdown("**bold**")
        const italicResult = parseMarkdown("*italic*")

        expect(boldResult.content?.[0]?.content?.[0]?.marks?.[0]?.type).toBe("bold")
        expect(italicResult.content?.[0]?.content?.[0]?.marks?.[0]?.type).toBe("italic")
      })
    })
  })

  describe("round-trip integrity", () => {
    const roundTrip = (markdown: string): string => {
      const parsed = parseMarkdown(markdown)
      return serializeToMarkdown(parsed)
    }

    it("should preserve mixed document", () => {
      const md = `# Heading

This is a paragraph with **bold** and *italic* text.

\`\`\`js
const x = 1
\`\`\`

- List item one
- List item two`

      const result = roundTrip(md)
      expect(result).toContain("# Heading")
      expect(result).toContain("**bold**")
      expect(result).toContain("*italic*")
      expect(result).toContain("```js")
      expect(result).toContain("- List item")
    })
  })

  describe("mentions and channels", () => {
    describe("serialization", () => {
      it("should wrap mention with bold when adjacent text is bold", () => {
        // When user selects "@here hello" and applies bold, ProseMirror produces:
        // [mention @here] [text " hello" with bold mark]
        // This should serialize as **@here hello** (not @here ** hello**)
        const doc: JSONContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "mention",
                  attrs: { id: "broadcast:here", slug: "here", name: "Here", mentionType: "broadcast" },
                },
                { type: "text", text: " hello", marks: [{ type: "bold" }] },
              ],
            },
          ],
        }

        expect(serializeToMarkdown(doc)).toBe("**[@here](broadcast:here) hello**")
      })

      it("should preserve trailing whitespace outside bold marks", () => {
        // "Hello @ariadne " with bold should become "**Hello @ariadne** " not "**Hello @ariadne **"
        const doc: JSONContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Hello ", marks: [{ type: "bold" }] },
                {
                  type: "mention",
                  attrs: { id: "persona_1", slug: "ariadne", name: "Ariadne", mentionType: "persona" },
                },
                { type: "text", text: " ", marks: [{ type: "bold" }] },
              ],
            },
          ],
        }

        expect(serializeToMarkdown(doc)).toBe("**Hello [@ariadne](persona:persona_1)** ")
      })
    })

    describe("parsing", () => {
      it("keeps mentions, channels, slash commands, and emoji as plain text when token parsing is disabled", () => {
        const source = "See #general and @alice\n\n/todo\n\n:wave:"
        const result = parseMarkdown(source, undefined, undefined, {
          enableMentions: false,
          enableChannels: false,
          enableSlashCommands: false,
          enableEmoji: false,
        })

        expect(serializeToMarkdown(result)).toBe(source)
        expect(result.content?.flatMap((block) => block.content ?? []).every((node) => node.type === "text")).toBe(true)
      })
    })
  })

  describe("attachment references", () => {
    describe("serialization", () => {
      it("should skip uploading attachments in serialization", () => {
        const doc: JSONContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Text with " },
                {
                  type: "attachmentReference",
                  attrs: {
                    id: "temp_123",
                    filename: "uploading.png",
                    mimeType: "image/png",
                    sizeBytes: 1024,
                    status: "uploading",
                    imageIndex: 1,
                    error: null,
                  },
                },
                { type: "text", text: " in progress" },
              ],
            },
          ],
        }

        expect(serializeToMarkdown(doc)).toBe("Text with  in progress")
      })

      it("should skip error attachments in serialization", () => {
        const doc: JSONContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "attachmentReference",
                  attrs: {
                    id: "temp_456",
                    filename: "failed.png",
                    mimeType: "image/png",
                    sizeBytes: 1024,
                    status: "error",
                    imageIndex: 1,
                    error: "Upload failed",
                  },
                },
              ],
            },
          ],
        }

        expect(serializeToMarkdown(doc)).toBe("")
      })
    })

    describe("parsing", () => {
      it("should not confuse regular links with attachment references", () => {
        const result = parseMarkdown("[link](https://example.com)")
        const content = result.content?.[0]?.content

        expect(content?.[0]?.type).toBe("text")
        expect(content?.[0]?.marks?.[0]?.type).toBe("link")
        expect(content?.[0]?.marks?.[0]?.attrs?.href).toBe("https://example.com")
      })
    })
  })
})
