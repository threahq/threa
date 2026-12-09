import { ENQUEUE_COMMAND, type JSONContent } from "@threahq/types"

export interface ExtractedCommand {
  name: string
  clientActionId: string | null
}

export interface RawTextCommand {
  name: string
  args: string
}

export type EnqueueDirective = { kind: "enqueue-message"; content: JSONContent } | { kind: "empty-enqueue" }

const ENQUEUE_TOKEN = new RegExp(`(^|\\s+)/${ENQUEUE_COMMAND}(?=\\s|$)(\\s*)`, "giu")
const NOT_A_BOUNDARY = "\uFFFC"

const isCode = (node: JSONContent) => node.marks?.some((mark) => mark.type === "code") === true
const isEnqueueNode = (node: JSONContent) =>
  node.type === "slashCommand" && String(node.attrs?.name ?? "").toLowerCase() === ENQUEUE_COMMAND
const PRUNABLE_WHEN_EMPTIED = new Set([
  "paragraph",
  "heading",
  "listItem",
  "bulletList",
  "orderedList",
  "taskItem",
  "taskList",
  "blockquote",
])

function hasBoundaryAt(node: JSONContent | undefined, edge: "start" | "end"): boolean {
  if (!node || node.type === "hardBreak") return true
  if (node.type !== "text" || isCode(node)) return false
  return (edge === "end" ? /\s$/u : /^\s/u).test(node.text ?? "")
}

function stripTextTokens(text: string, before: JSONContent | undefined, after: JSONContent | undefined): string {
  const lead = hasBoundaryAt(before, "end") ? "" : NOT_A_BOUNDARY
  const trail = hasBoundaryAt(after, "start") ? "" : NOT_A_BOUNDARY
  let source = `${lead}${text}${trail}`
  for (;;) {
    const stripped = source.replace(ENQUEUE_TOKEN, (_, pre: string, post: string) => (pre && post ? " " : ""))
    if (stripped === source) return stripped.slice(lead.length, stripped.length - trail.length)
    source = stripped
  }
}

function stripEnqueueTokens(node: JSONContent, typed: boolean): JSONContent {
  const children = node.content
  if (!children || node.type === "codeBlock") return node
  let changed = false
  let afterRemovedNode = false
  const kept: JSONContent[] = []
  children.forEach((child, index) => {
    if (isEnqueueNode(child)) {
      changed = true
      afterRemovedNode = true
      return
    }
    let next = child
    if (child.type === "text" && !isCode(child)) {
      if (typed) {
        const text = stripTextTokens(child.text ?? "", children[index - 1], children[index + 1])
        if (text !== child.text) next = { ...child, text }
      }
    } else if (child.content) {
      next = stripEnqueueTokens(child, typed)
      if (next !== child && !next.content?.length && PRUNABLE_WHEN_EMPTIED.has(next.type ?? "")) {
        changed = true
        return
      }
    }
    changed ||= next !== child
    if (next.type === "text" && !next.text) {
      afterRemovedNode = true
      return
    }
    if (afterRemovedNode && next.type === "text") {
      const text = next.text ?? ""
      if (hasBoundaryAt(kept.at(-1), "end")) next = { ...next, text: text.replace(/^\s+/u, "") }
      else if (!isCode(next) && !/^\s/u.test(text)) next = { ...next, text: ` ${text}` }
    }
    afterRemovedNode = false
    if (next.type !== "text" || next.text) kept.push(next)
  })
  const last = kept.at(-1)
  if (afterRemovedNode && last?.type === "text") {
    const text = (last.text ?? "").replace(/\s+$/u, "")
    if (text) kept[kept.length - 1] = { ...last, text }
    else kept.pop()
  }
  return changed ? { ...node, content: kept } : node
}

function hasContent(node: JSONContent): boolean {
  if (node.type === "text") return (node.text ?? "").trim().length > 0
  if (node.type === "hardBreak") return false
  if (!node.content?.length) return !["doc", "paragraph", "heading"].includes(node.type ?? "")
  return node.content.some(hasContent)
}

export function offersEnqueue(commands: readonly { name: string }[]): boolean {
  return commands.some((command) => command.name.toLowerCase() === ENQUEUE_COMMAND)
}

export function extractEnqueueDirective(content: JSONContent, { typed }: { typed: boolean }): EnqueueDirective | null {
  const stripped = stripEnqueueTokens(content, typed)
  if (stripped === content) return null
  return hasContent(stripped) ? { kind: "enqueue-message", content: stripped } : { kind: "empty-enqueue" }
}

export function withEnqueueDirective(content: JSONContent): JSONContent {
  const directive: JSONContent = { type: "slashCommand", attrs: { name: ENQUEUE_COMMAND } }
  const [first, ...rest] = content.content ?? []
  if (first?.type === "paragraph") {
    const lead = first.content?.length ? [directive, { type: "text", text: " " }] : [directive]
    return { ...content, content: [{ ...first, content: [...lead, ...(first.content ?? [])] }, ...rest] }
  }
  return { ...content, content: [{ type: "paragraph", content: [directive] }, ...(content.content ?? [])] }
}

export function extractCommandNode(content: JSONContent): ExtractedCommand | null {
  if (content.type === "slashCommand") {
    const name = content.attrs?.name
    if (typeof name !== "string") return null
    const clientActionId = content.attrs?.clientActionId
    return {
      name,
      clientActionId: typeof clientActionId === "string" ? clientActionId : null,
    }
  }
  for (const child of content.content ?? []) {
    const found = extractCommandNode(child)
    if (found !== null) return found
  }
  return null
}

export function extractCommandFromRawText(content: JSONContent): RawTextCommand | null {
  if (content.type !== "doc") return null
  const paragraphs = content.content ?? []
  if (paragraphs.length !== 1) return null
  const paragraph = paragraphs[0]
  if (paragraph.type !== "paragraph") return null
  const nodes = paragraph.content ?? []
  if (nodes.length !== 1) return null
  const textNode = nodes[0]
  if (textNode.type !== "text" || typeof textNode.text !== "string") return null

  const trimmed = textNode.text.trim()
  const match = trimmed.match(/^\/([\w-]+)(?:\s+(.*))?$/s)
  if (!match) return null

  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  }
}

export function commandDoc(name: string, args: string): JSONContent {
  const trimmed = args.trim()
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "slashCommand", attrs: { name } },
          ...(trimmed.length > 0 ? [{ type: "text", text: ` ${trimmed}` }] : []),
        ],
      },
    ],
  }
}
