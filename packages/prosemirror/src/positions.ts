import type { JSONContent } from "@threahq/types"

export const LEAF_NODE_TYPES: ReadonlySet<string> = new Set([
  "text",
  "hardBreak",
  "horizontalRule",
  "mention",
  "channelLink",
  "slashCommand",
  "emoji",
  "math",
  "attachmentReference",
  "memoEmbed",
  "docEmbed",
  "giphyEmbed",
  "inAppLink",
  "quoteReply",
  "sharedMessage",
])

export const CONTAINER_NODE_TYPES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "heading",
  "codeBlock",
  "blockquote",
  "agentBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
])

export class UnknownNodeTypeError extends Error {
  constructor(public readonly nodeType: string) {
    super(`Cannot size unknown ProseMirror node type "${nodeType}"`)
    this.name = "UnknownNodeTypeError"
  }
}

export function nodeSize(node: JSONContent): number {
  if (node.type === "text") return node.text?.length ?? 0
  const type = node.type ?? ""
  if (LEAF_NODE_TYPES.has(type)) return 1
  if (CONTAINER_NODE_TYPES.has(type) || node.content) return 2 + contentSize(node)
  throw new UnknownNodeTypeError(type)
}

export function docContentSize(doc: JSONContent): number {
  return contentSize(doc)
}

function contentSize(node: JSONContent): number {
  let size = 0
  for (const child of node.content ?? []) {
    size += nodeSize(child)
  }
  return size
}
