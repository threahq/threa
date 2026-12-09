import type { JSONContent } from "@threahq/types"

export const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }

export function isEmptyContent(contentJson: JSONContent | undefined): boolean {
  if (!contentJson) return true
  if (!contentJson.content) return true
  return contentJson.content.every((node) => node.type === "paragraph" && (!node.content || node.content.length === 0))
}

const BLOCK_ATOM_TYPES = new Set(["quoteReply", "sharedMessage"])

export function ensureTrailingParagraph(contentJson: JSONContent): JSONContent {
  const blocks = contentJson.content
  if (!blocks || blocks.length === 0) return contentJson
  const last = blocks[blocks.length - 1]
  if (!last || !BLOCK_ATOM_TYPES.has(last.type ?? "")) return contentJson
  return { ...contentJson, content: [...blocks, { type: "paragraph" }] }
}
