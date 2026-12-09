import type { QueryNode } from "./types"

export function serialize(nodes: QueryNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === "filter") {
        return `${node.filterType}:${node.value}`
      }
      if (node.isQuoted) {
        return `"${node.text}"`
      }
      return node.text
    })
    .join(" ")
}
