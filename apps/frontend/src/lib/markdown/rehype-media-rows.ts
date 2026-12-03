import { parseAttachmentMetadata } from "@threahq/prosemirror"

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

export function isSingleImage(node: { properties?: Record<string, unknown> } | undefined): boolean {
  return node?.properties?.dataSingleImage === true
}

const MEDIA_ROW_CLASS = ["flex", "flex-wrap", "items-start", "gap-x-2"]

/**
 * Inline images never share a line with text. Each run of them, with nothing but whitespace between, moves into a row
 * of its own where the images sit side by side; the text before and after keeps its own lines. Table cells keep their
 * images inline.
 */
export function rehypeMediaRows() {
  return (tree: HastNode) => {
    rewrite(tree)
  }
}

function rewrite(node: HastNode): void {
  if (!node.children || node.tagName === "td" || node.tagName === "th" || node.tagName === "a") return
  for (const child of node.children) rewrite(child)
  node.children = groupRuns(node.children)
}

function groupRuns(children: HastNode[]): HastNode[] {
  if (!children.some(isInlineImage)) return children
  const out: HastNode[] = []
  let run: HastNode[] = []
  for (const child of children) {
    if (isInlineImage(child)) {
      // The row is a line of its own, so the breaks and spaces that ended the line before it go.
      if (run.length === 0) trimEnd(out)
      run.push(child)
    } else if (run.length > 0 && child.tagName === "br") {
      // A hard break ends the row, as it ends the line in the composer.
      out.push(mediaRow(run))
      run = []
    } else if (run.length > 0 && isBlank(child)) {
      continue
    } else {
      if (run.length > 0) {
        out.push(mediaRow(run))
        run = []
        if (child.type === "text" && child.value) child.value = child.value.replace(/^\s+/, "")
      }
      out.push(child)
    }
  }
  if (run.length > 0) out.push(mediaRow(run))
  return out
}

function mediaRow(images: HastNode[]): HastNode {
  if (images.length === 1) images[0].properties = { ...images[0].properties, dataSingleImage: true }
  return {
    type: "element",
    tagName: "span",
    properties: { className: MEDIA_ROW_CLASS, dataMediaRow: true },
    children: images,
  }
}

function isInlineImage(node: HastNode): boolean {
  if (node.tagName !== "a") return false
  const href = node.properties?.href
  if (typeof href !== "string" || !href.startsWith("attachment:")) return false
  const title = node.properties?.title
  const { display, mimeType } = parseAttachmentMetadata(typeof title === "string" ? title : undefined)
  return display === "inline" && !!mimeType?.startsWith("image/")
}

function isBlank(node: HastNode): boolean {
  return node.tagName === "br" || (node.type === "text" && !node.value?.trim())
}

function trimEnd(out: HastNode[]): void {
  while (out.length > 0 && isBlank(out[out.length - 1])) out.pop()
  const last = out.at(-1)
  if (last?.type === "text" && last.value) last.value = last.value.replace(/\s+$/, "")
}
