interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

export function remarkQuoteBreaks() {
  return (tree: MdastNode) => {
    breakLinesInChildren(tree, false)
  }
}

function breakLinesInChildren(node: MdastNode, inQuote: boolean): void {
  if (!node.children) return
  const next: MdastNode[] = []
  for (const child of node.children) {
    if (inQuote && child.type === "text" && child.value?.includes("\n")) {
      child.value.split("\n").forEach((line, index) => {
        if (index > 0) next.push({ type: "break" })
        if (line) next.push({ type: "text", value: line })
      })
      continue
    }
    breakLinesInChildren(child, inQuote || child.type === "blockquote")
    next.push(child)
  }
  node.children = next
}
