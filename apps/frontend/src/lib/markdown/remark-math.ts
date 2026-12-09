import { splitMathTokens, unescapeTableCellTex } from "@threahq/prosemirror"

interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
  data?: Record<string, unknown>
}

export function remarkThreaMath() {
  return (tree: MdastNode) => {
    splitMathInChildren(tree, false)
  }
}

function splitMathInChildren(node: MdastNode, inTableCell: boolean): void {
  if (!node.children) return
  const next: MdastNode[] = []
  let replaced = false
  for (const child of node.children) {
    if (child.type === "html" && typeof child.value === "string") {
      child.value = restoreMathSource(child.value)
    }
    if (child.type === "text" && typeof child.value === "string") {
      const parts = splitMathTokens(child.value)
      if (parts) {
        next.push(
          ...parts.map((part) => {
            if (!("tex" in part)) return textNode(part.text)
            return mathNode(inTableCell ? unescapeTableCellTex(part.tex) : part.tex, part.display)
          })
        )
        replaced = true
        continue
      }
    }
    splitMathInChildren(child, inTableCell || child.type === "tableCell")
    next.push(child)
  }
  if (replaced) node.children = next
}

function restoreMathSource(html: string): string {
  const parts = splitMathTokens(html)
  if (!parts) return html
  return parts
    .map((part) => {
      if (!("tex" in part)) return part.text
      const delimiter = part.display ? "$$" : "$"
      return delimiter + part.tex + delimiter
    })
    .join("")
}

function textNode(value: string): MdastNode {
  return { type: "text", value }
}

function mathNode(tex: string, display: boolean): MdastNode {
  return {
    type: "math",
    value: tex,
    data: {
      hName: "span",
      hProperties: { className: display ? ["math", "math-display"] : ["math", "math-inline"] },
      hChildren: [{ type: "text", value: tex }],
    },
  }
}
