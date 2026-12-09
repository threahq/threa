import type { JSONContent } from "@threahq/types"

export function countAttachmentReferences(content: JSONContent | null | undefined): Map<string, number> {
  const counts = new Map<string, number>()
  const visit = (node: JSONContent) => {
    if (node.type === "attachmentReference" && typeof node.attrs?.id === "string") {
      counts.set(node.attrs.id, (counts.get(node.attrs.id) ?? 0) + 1)
    }
    for (const child of node.content ?? []) visit(child)
  }
  if (content) visit(content)
  return counts
}
