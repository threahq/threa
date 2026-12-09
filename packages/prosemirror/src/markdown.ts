import type { ContentRange, JSONContent, JSONContentMark } from "@threahq/types"
import {
  actorTypeFromMentionId,
  readLineEnd,
  isResolvedChannelLinkId,
  MENTION_PATTERN,
  CHANNEL_PATTERN,
} from "@threahq/types"
import {
  escapeMarkdownLinkText,
  parseAttachmentMetadata,
  serializeAttachmentMetadata,
  unescapeMarkdownLinkText,
} from "./attachment-markdown"
import { extractMath, splitMathTokens, unescapeTableCellTex } from "./math"
import {
  buildAgentBlockHref,
  buildDocHref,
  buildGiphyHref,
  buildMemoHref,
  buildQuoteHref,
  buildSharedMessageHref,
  docPointerLabel,
  giphyPointerLabel,
  memoPointerLabel,
  parseAgentBlockHref,
  parseGiphyHref,
  parseMentionPointerHref,
  parseQuoteHref,
  parseSharedMessageHref,
  privateQuoteAttrs,
  type ReferencePin,
} from "./pointer-urls"

const HARD_BREAK_MARKDOWN = "\\\n"
const HARD_BREAK_TOKEN = "\uE002"

function pointerLinkLabel(label: string): string {
  return label.replace(/\\/g, "\\\\").replace(/\]/g, "\\]")
}

export const INLINE_MARKDOWN_PATTERN = [
  /(\[((?:\\.|[^\\\]])+)\]\(attachment:([^)\s"]+)(?:\s+"((?:\\"|\\\\|[^"])*)")?\))|(\[((?:\\.|[^\\\]])+)\]\(memo:([\w-]+)\))|(\[((?:\\.|[^\\\]])+)\]\(doc:([\w-]+)(?:#([\w-]+))?\))|(\[([^\]]+)\]\(([^)]+)\))|(\*\*\*(.+?)\*\*\*)|(\*\*(.+?)\*\*)|(?<!\*)(\*([^*]+?)\*)(?!\*)|(\~\~(.+?)\~\~)|(`([^`]+)`)/
    .source,
  `(${MENTION_PATTERN.source})`,
  `(${CHANNEL_PATTERN.source})`,
  /(:([\w+-]+):)/.source,
].join("|")

export function serializeToMarkdown(content: JSONContent): string {
  if (!content.content) return ""
  const nodes = content.content
  const out: string[] = []
  let i = 0
  while (i < nodes.length) {
    const node = nodes[i]
    if (node.type === "tableRow") {
      const rows: JSONContent[] = []
      while (i < nodes.length && nodes[i].type === "tableRow") {
        rows.push(nodes[i])
        i++
      }
      out.push(serializeTable({ type: "table", content: rows }))
      continue
    }
    out.push(serializeNode(node))
    i++
  }
  return out.join("\n\n")
}

function listItemMarker(node: JSONContent, listIndex?: number): string {
  if (node.type === "taskItem") return node.attrs?.checked ? "- [x] " : "- [ ] "
  return typeof listIndex === "number" ? `${listIndex}. ` : "- "
}

function serializeNode(node: JSONContent, listDepth = 0, listIndex?: number): string {
  if (!node) return ""

  switch (node.type) {
    case "paragraph":
      return serializeInlineLines(node.content)

    case "heading": {
      const level = (node.attrs?.level as number) ?? 1
      return "#".repeat(level) + " " + serializeInlineLines(node.content)
    }

    case "codeBlock": {
      const lang = (node.attrs?.language as string) ?? ""
      const code = node.content?.map((n) => n.text ?? "").join("") ?? ""
      return "```" + lang + "\n" + code + "\n```"
    }

    case "blockquote": {
      const quoted = node.content?.map((n) => serializeNode(n)).join("\n") ?? ""
      return quoted
        .split("\n")
        .map((line) => (line ? "> " + line : ">"))
        .join("\n")
    }

    case "quoteReply": {
      const { messageId, streamId, authorName, authorId, actorType, snippet, version, range } = node.attrs as {
        messageId: string
        streamId: string
        authorName: string
        authorId: string
        actorType: string
        snippet: string
        version?: number | null
        range?: ContentRange | null
      }
      if (node.attrs?.private) {
        return `> — [Private quote](${buildQuoteHref({ streamId, messageId, authorId: "", actorType: "user", private: true })})`
      }
      const quotedLines = snippet
        .split("\n")
        .map((line) => "> " + line)
        .join("\n")
      const escapedAuthor = authorName.replace(/\\/g, "\\\\").replace(/\]/g, "\\]")
      const href = buildQuoteHref({ streamId, messageId, authorId, actorType, version, range })
      return `${quotedLines}\n>\n> — [${escapedAuthor}](${href})`
    }

    case "agentBlock": {
      const { authorId, authorName } = node.attrs as { authorId: string; authorName: string }
      const escapedAuthor = authorName.replace(/\\/g, "\\\\").replace(/\]/g, "\\]")
      const href = buildAgentBlockHref({ authorId })
      const body = serializeToMarkdown({ type: "doc", content: node.content ?? [] })
      const lines = [`— [${escapedAuthor}](${href})`, "", ...body.split("\n")]
      return lines.map((line) => (line ? "> " + line : ">")).join("\n")
    }

    case "sharedMessage": {
      const { messageId, streamId, authorName, conversationId, version, range } = node.attrs as {
        messageId: string
        streamId: string
        authorName?: string
        conversationId?: string
        version?: number | null
        range?: ContentRange | null
      }
      const rawName = authorName && authorName.length > 0 ? authorName : "another stream"
      const escapedName = rawName.replace(/\\/g, "\\\\").replace(/\]/g, "\\]")
      return `Shared a message from [${escapedName}](${buildSharedMessageHref({ streamId, messageId, conversationId, version, range })})`
    }

    case "bulletList":
    case "taskList":
      return (
        node.content
          ?.map((item) => serializeNode(item, listDepth))
          .filter(Boolean)
          .join("\n") ?? ""
      )

    case "orderedList":
      return (
        node.content
          ?.map((item, i) => serializeNode(item, listDepth, i + 1))
          .filter(Boolean)
          .join("\n") ?? ""
      )

    case "taskItem":
    case "listItem": {
      const indent = "  ".repeat(listDepth)
      const marker = listItemMarker(node, listIndex)
      const content =
        node.content
          ?.map((n) => serializeNode(n, listDepth + 1))
          .filter(Boolean)
          .join("\n") ?? ""
      return indent + marker + content
    }

    case "horizontalRule":
      return "---"

    case "hardBreak":
      return HARD_BREAK_MARKDOWN

    case "table":
      return serializeTable(node)

    default:
      return serializeInlineLines(node.content)
  }
}

function serializeTable(node: JSONContent): string {
  const rows = node.content ?? []
  if (rows.length === 0) return ""

  const grid: string[][] = rows.map((row) => {
    const cells = row.content ?? []
    return cells.map((cell) => serializeTableCell(cell))
  })

  const columnCount = grid.reduce((max, row) => Math.max(max, row.length), 0)
  if (columnCount === 0) return ""

  for (const row of grid) {
    while (row.length < columnCount) row.push("")
  }

  const headerCells = grid[0]
  const separator = Array.from({ length: columnCount }, () => "---")
  const bodyRows = grid.slice(1)

  const lines: string[] = []
  lines.push(`| ${headerCells.join(" | ")} |`)
  lines.push(`| ${separator.join(" | ")} |`)
  for (const row of bodyRows) {
    lines.push(`| ${row.join(" | ")} |`)
  }
  return lines.join("\n")
}

function serializeTableCell(cell: JSONContent): string {
  const blocks = cell.content ?? []
  if (blocks.length === 0) return ""
  const lines = blocks.map((block) => serializeInline(block.content)).filter((line) => line.length > 0)
  const escaped = lines.map((line) => line.replace(/<br\s*\/?>/gi, "&lt;br&gt;"))
  const joined = escaped.join("<br>")
  return joined
    .replace(/\|/g, "\\|")
    .replaceAll(HARD_BREAK_TOKEN + "\n", "<br>")
    .replace(/\n/g, "<br>")
    .trim()
}

function mentionPointerUrl(id: string): string | null {
  const actorType = actorTypeFromMentionId(id)
  if (actorType === "broadcast") return id
  if (actorType === "user" || actorType === "persona" || actorType === "bot") return `${actorType}:${id}`
  return null
}

export function attachmentReferenceLabel(attrs: { filename?: unknown; imageIndex?: unknown }): string {
  if (typeof attrs.filename === "string" && attrs.filename.length > 0) return attrs.filename
  if (typeof attrs.imageIndex === "number" && attrs.imageIndex > 0) return `Image #${attrs.imageIndex}`
  return "Attachment"
}

function getNodeText(node: JSONContent): string {
  if (node.type === "hardBreak") return HARD_BREAK_TOKEN + "\n"
  if (node.type === "mention") {
    const slug = node.attrs?.slug as string
    if (!slug) return ""
    const id = node.attrs?.id
    const url = typeof id === "string" ? mentionPointerUrl(id) : null
    return url ? `[@${escapeMarkdownLinkText(slug)}](${url})` : `@${slug}`
  }
  if (node.type === "channelLink") {
    const slug = node.attrs?.slug as string
    if (!slug) return ""
    const id = node.attrs?.id
    return typeof id === "string" && isResolvedChannelLinkId(id)
      ? `[#${escapeMarkdownLinkText(slug)}](channel:${id})`
      : `#${slug}`
  }
  if (node.type === "slashCommand") {
    const name = node.attrs?.name as string
    return name ? `/${name}` : ""
  }
  if (node.type === "attachmentReference") {
    const id = node.attrs?.id as string
    const status = node.attrs?.status as string

    if (status === "uploading" || status === "error") {
      return ""
    }

    const displayText = attachmentReferenceLabel(node.attrs ?? {})
    const escapedDisplayText = escapeMarkdownLinkText(displayText)
    const metadata = serializeAttachmentMetadata(node.attrs)
    return `[${escapedDisplayText}](attachment:${id}${metadata})`
  }
  if (node.type === "emoji") {
    const shortcode = node.attrs?.shortcode as string
    return shortcode ? `:${shortcode}:` : ""
  }
  if (node.type === "memoEmbed") {
    const memoId = node.attrs?.memoId as string
    if (!memoId) return ""
    return `[${pointerLinkLabel(memoPointerLabel(node.attrs?.title))}](${buildMemoHref({ memoId })})`
  }
  if (node.type === "docEmbed") {
    const docId = node.attrs?.docId as string
    if (!docId) return ""
    const href = buildDocHref({ docId, blockId: node.attrs?.blockId as string | null | undefined })
    return `[${pointerLinkLabel(docPointerLabel(node.attrs?.title))}](${href})`
  }
  if (node.type === "inAppLink") {
    const url = node.attrs?.url as string
    if (!url) return ""
    const name = node.attrs?.name as string | undefined
    const rawLabel = name && name.length > 0 ? name : url
    return `[${escapeMarkdownLinkText(rawLabel)}](${url})`
  }
  if (node.type === "giphyEmbed") {
    const giphyUrl = node.attrs?.giphyUrl as string
    if (!giphyUrl) return ""
    const width = node.attrs?.width as number | undefined
    const height = node.attrs?.height as number | undefined
    return `[${giphyPointerLabel(node.attrs?.title)}](${buildGiphyHref({ giphyUrl, width, height })})`
  }
  if (node.type === "text") return (node.text ?? "").replaceAll(HARD_BREAK_TOKEN, "")
  return ""
}

function isAtomNode(node: JSONContent): boolean {
  return (
    node.type === "mention" ||
    node.type === "channelLink" ||
    node.type === "slashCommand" ||
    node.type === "attachmentReference" ||
    node.type === "emoji" ||
    node.type === "memoEmbed" ||
    node.type === "docEmbed" ||
    node.type === "inAppLink" ||
    node.type === "giphyEmbed" ||
    node.type === "math"
  )
}

function getEffectiveMarks(nodes: JSONContent[], index: number): JSONContentMark[] {
  const node = nodes[index]

  if (node.type === "text") {
    return node.marks ?? []
  }

  if (isAtomNode(node)) {
    for (let i = index + 1; i < nodes.length; i++) {
      if (nodes[i].type === "text" && nodes[i].marks?.length) {
        return nodes[i].marks!
      }
      if (!isAtomNode(nodes[i])) break
    }
    for (let i = index - 1; i >= 0; i--) {
      if (nodes[i].type === "text" && nodes[i].marks?.length) {
        return nodes[i].marks!
      }
      if (!isAtomNode(nodes[i])) break
    }
  }

  return []
}

function sameMark(a: JSONContentMark, b: JSONContentMark): boolean {
  return a.type === b.type && JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {})
}

function marksEqual(a: JSONContentMark[], b: JSONContentMark[]): boolean {
  return a.length === b.length && a.every((mark) => b.some((other) => sameMark(mark, other)))
}

interface MarkedRun {
  text: string
  marks: JSONContentMark[]
}

function wrapWithMark(text: string, mark: JSONContentMark): string {
  switch (mark.type) {
    case "bold":
      return `**${text}**`
    case "italic":
      return `*${text}*`
    case "strike":
      return `~~${text}~~`
    case "code":
      return "`" + text + "`"
    case "link":
      return `[${text}](${resolveSerializedLinkHref(text, (mark.attrs?.href as string) ?? "")})`
    default:
      return text
  }
}

function wrapKeepingEdges(text: string, mark: JSONContentMark): string {
  const leading = text.match(/^\s*/)?.[0] ?? ""
  const trailing = text.match(/\s*$/)?.[0] ?? ""
  const core = text.slice(leading.length, text.length - trailing.length)
  return core ? leading + wrapWithMark(core, mark) + trailing : text
}

function spansRun(run: MarkedRun, mark: JSONContentMark): boolean {
  if (!run.marks.some((other) => sameMark(other, mark))) return false
  return mark.type !== "code" || run.marks.length === 1
}

function runLength(runs: MarkedRun[], start: number, mark: JSONContentMark): number {
  let end = start
  while (end < runs.length && spansRun(runs[end], mark)) end++
  return end - start
}

function serializeInnerRuns(runs: MarkedRun[], start: number, span: number, outer: JSONContentMark): string {
  const inner = runs
    .slice(start, start + span)
    .map((run) => ({ text: run.text, marks: run.marks.filter((mark) => !sameMark(mark, outer)) }))
  return serializeRuns(inner)
}

const STAR_MARKS = new Set(["bold", "italic"])

function pickOuterMark(runs: MarkedRun[], start: number): JSONContentMark | null {
  const { marks } = runs[start]
  const candidates = marks.length > 1 ? marks.filter((mark) => mark.type !== "code") : marks
  let best: JSONContentMark | null = null
  let bestLength = 0
  for (const mark of candidates) {
    const length = runLength(runs, start, mark)
    if (length >= bestLength) {
      best = mark
      bestLength = length
    }
  }
  return best
}

function serializeRuns(runs: MarkedRun[]): string {
  let out = ""
  let index = 0
  while (index < runs.length) {
    const outer = pickOuterMark(runs, index)
    if (!outer) {
      out += runs[index].text
      index++
      continue
    }
    let span = runLength(runs, index, outer)
    let inner = serializeInnerRuns(runs, index, span, outer)
    while (span > 1 && STAR_MARKS.has(outer.type) && /^\*|\*$/.test(inner.trim())) {
      span--
      inner = serializeInnerRuns(runs, index, span, outer)
    }
    out += wrapKeepingEdges(inner, outer)
    index += span
  }
  return out
}

function resolveSerializedLinkHref(displayText: string, href: string): string {
  if (!href) return href

  try {
    const displayUrl = new URL(displayText)
    const hrefUrl = new URL(href)

    if (
      !hrefUrl.hash &&
      displayUrl.hash &&
      displayUrl.origin === hrefUrl.origin &&
      displayUrl.pathname === hrefUrl.pathname &&
      displayUrl.search === hrefUrl.search
    ) {
      return displayText
    }
  } catch {
    return href
  }

  return href
}

function serializeMath(node: JSONContent, before: string, after: string): string {
  const raw = node.attrs?.tex
  const tex = typeof raw === "string" ? raw.trim() : ""
  if (!tex) return ""
  if (node.attrs?.display) return tex.includes("$$") ? `\\[${tex}\\]` : `$$${tex}$$`
  const ambiguous = tex.includes("$") || /[\w$\\]$/.test(before) || /^[\d$]/.test(after)
  return ambiguous ? `\\(${tex}\\)` : `$${tex}$`
}

function serializeInlineLines(nodes: JSONContent[] | undefined): string {
  const escape = (text: string) => text.replace(/\\+$/, (run) => run + run)
  return serializeInline(nodes)
    .split("\n")
    .map((line) => {
      const breakAt = line.indexOf(HARD_BREAK_TOKEN)
      if (breakAt === -1) return escape(line)
      return escape(line.slice(0, breakAt)) + line.slice(breakAt + 1) + "\\"
    })
    .join("\n")
}

function serializeInline(content: JSONContent[] | undefined): string {
  if (!content) return ""
  let end = content.length
  while (end > 0 && content[end - 1].type === "hardBreak") end--
  const nodes = content.slice(0, end)

  const texts = nodes.map((node) => (node.type === "math" ? "" : getNodeText(node)))
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].type !== "math") continue
    texts[i] = serializeMath(nodes[i], texts.slice(0, i).join(""), texts.slice(i + 1).join(""))
  }

  const groups: MarkedRun[] = []

  for (let i = 0; i < nodes.length; i++) {
    const text = texts[i]
    if (!text) continue

    const marks = getEffectiveMarks(nodes, i)

    if (groups.length > 0 && marksEqual(groups[groups.length - 1].marks, marks)) {
      groups[groups.length - 1].text += text
    } else {
      groups.push({ text, marks })
    }
  }

  return serializeRuns(groups)
}

export type MentionTypeLookup = (slug: string) => "user" | "persona" | "bot" | "broadcast" | "me" | null

export type EmojiLookup = (shortcode: string) => string | null

export interface ParseMarkdownOptions {
  enableMentions?: boolean
  enableChannels?: boolean
  enableSlashCommands?: boolean
  enableEmoji?: boolean
  isKnownCommand?: (name: string) => boolean
  isKnownChannel?: (slug: string) => boolean
  emojiAsText?: boolean
}

interface ParseOptions extends ParseMarkdownOptions {
  getMentionType?: MentionTypeLookup
  getEmoji?: EmojiLookup
  balancedLinkHrefs?: Map<string, string>
}

const LIST_LINE_PATTERN = /^(\s*)([-*]|\d+\.)\s(.*)$/

const TASK_ITEM_PATTERN = /^\[([ xX])\](?: (.*))?$/

type ListKind = "bullet" | "ordered" | "task"

type ListLine =
  | { indent: number; kind: "bullet" | "ordered"; text: string }
  | { indent: number; kind: "task"; checked: boolean; text: string }

const LIST_NODE_TYPES: Record<ListKind, string> = {
  bullet: "bulletList",
  ordered: "orderedList",
  task: "taskList",
}

function listItemNode(line: ListLine, content: JSONContent[]): JSONContent {
  if (line.kind === "task") return { type: "taskItem", attrs: { checked: line.checked }, content }
  return { type: "listItem", content }
}

function parseListLine(match: RegExpMatchArray): ListLine {
  const indent = match[1].length
  if (match[2] !== "-" && match[2] !== "*") return { indent, kind: "ordered", text: match[3] }
  const task = match[3].match(TASK_ITEM_PATTERN)
  if (task) return { indent, kind: "task", checked: task[1] !== " ", text: task[2] ?? "" }
  return { indent, kind: "bullet", text: match[3] }
}

function buildListNode(
  listLines: ListLine[],
  startIndex: number,
  baseIndent: number,
  options: ParseOptions
): { node: JSONContent; nextIndex: number } {
  const kind = listLines[startIndex].kind
  const items: JSONContent[] = []
  let i = startIndex

  while (i < listLines.length && listLines[i].indent >= baseIndent) {
    const listLine = listLines[i]

    if (listLine.indent > baseIndent) {
      const nested = buildListNode(listLines, i, listLine.indent, options)
      const lastItem = items[items.length - 1]
      lastItem.content = [...(lastItem.content ?? []), nested.node]
      i = nested.nextIndex
      continue
    }

    if (listLine.kind !== kind) break

    items.push(listItemNode(listLine, [{ type: "paragraph", content: parseInlineMarkdown(listLine.text, options) }]))
    i++
  }

  return {
    node: { type: LIST_NODE_TYPES[kind], content: items },
    nextIndex: i,
  }
}

export function parseMarkdown(
  markdown: string,
  getMentionType?: MentionTypeLookup,
  getEmoji?: EmojiLookup,
  parseOptions: ParseMarkdownOptions = {}
): JSONContent {
  const options: ParseOptions = { getMentionType, getEmoji, ...parseOptions }
  if (!markdown.trim()) {
    return { type: "doc", content: [{ type: "paragraph" }] }
  }

  const source = markdown.replaceAll(HARD_BREAK_TOKEN, "")
  const lines = joinHardBreaks(extractMath(normalizeMarkdownTables(source)).split("\n"))
  const content: JSONContent[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (line.startsWith("```")) {
      const lang = line.slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i])
        i++
      }
      content.push({
        type: "codeBlock",
        attrs: { language: lang || null },
        content: codeLines.length ? [{ type: "text", text: codeLines.join("\n") }] : undefined,
      })
      i++
      continue
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
    if (headingMatch) {
      content.push({
        type: "heading",
        attrs: { level: headingMatch[1].length },
        content: parseInlineMarkdown(headingMatch[2], options),
      })
      i++
      continue
    }

    if (line.startsWith("> ") || line === ">") {
      const quoteLines: string[] = []
      while (i < lines.length && (lines[i].startsWith("> ") || lines[i] === ">")) {
        quoteLines.push(lines[i] === ">" ? "" : lines[i].slice(2))
        i++
      }

      const agentMatch = quoteLines[0]?.match(/^—\s*\[((?:\\.|[^\]])+)\]\((agent:[\w-]+)\)$/)
      const agentHref = agentMatch ? parseAgentBlockHref(agentMatch[2]) : null
      if (agentMatch && agentHref) {
        const bodyLines = quoteLines.slice(1)
        while (bodyLines.length > 0 && bodyLines[0] === "") bodyLines.shift()
        const body = parseMarkdown(bodyLines.join("\n"), options.getMentionType, options.getEmoji, options)
        content.push({
          type: "agentBlock",
          attrs: {
            authorId: agentHref.authorId,
            authorName: agentMatch[1].replace(/\\([\]\\])/g, "$1"),
          },
          content: body.content ?? [{ type: "paragraph" }],
        })
        continue
      }

      const lastLine = quoteLines[quoteLines.length - 1]
      const quoteReplyMatch = lastLine?.match(/^—\s*\[((?:\\.|[^\]])+)\]\((quote:[\w\-/]+(?:\?[\w=&-]+)?)\)$/)
      const quoteHref = quoteReplyMatch ? parseQuoteHref(quoteReplyMatch[2]) : null

      if (quoteReplyMatch && quoteHref?.private) {
        content.push({ type: "quoteReply", attrs: privateQuoteAttrs(quoteHref) })
      } else if (quoteReplyMatch && quoteHref) {
        const authorName = quoteReplyMatch[1].replace(/\\([\]\\])/g, "$1")
        const snippetLines = quoteLines.slice(0, -1)
        while (snippetLines.length > 0 && snippetLines[snippetLines.length - 1] === "") {
          snippetLines.pop()
        }
        const snippet = snippetLines.join("\n").replaceAll(HARD_BREAK_TOKEN, HARD_BREAK_MARKDOWN)
        content.push({
          type: "quoteReply",
          attrs: {
            messageId: quoteHref.messageId,
            streamId: quoteHref.streamId,
            authorName,
            authorId: quoteHref.authorId,
            actorType: quoteHref.actorType,
            snippet,
            ...referencePinAttrs(quoteHref),
          },
        })
      } else {
        const quoteParagraphs = quoteLines.map((quoteLine): JSONContent => {
          const inlineContent = parseInlineMarkdown(quoteLine, options)
          return inlineContent.length > 0 ? { type: "paragraph", content: inlineContent } : { type: "paragraph" }
        })
        content.push({
          type: "blockquote",
          content: quoteParagraphs.length > 0 ? quoteParagraphs : [{ type: "paragraph" }],
        })
      }
      continue
    }

    if (LIST_LINE_PATTERN.test(line)) {
      const listLines: ListLine[] = []
      while (i < lines.length) {
        const match = lines[i].match(LIST_LINE_PATTERN)
        if (!match) break
        listLines.push(parseListLine(match))
        i++
      }

      let itemIndex = 0
      while (itemIndex < listLines.length) {
        const built = buildListNode(listLines, itemIndex, listLines[itemIndex].indent, options)
        content.push(built.node)
        itemIndex = built.nextIndex
      }
      continue
    }

    if (isTableSeparatorLine(lines[i + 1]) && isTableRowLine(line)) {
      const table = parseTableBlock(lines, i, options)
      if (table) {
        content.push(table.node)
        i = table.nextIndex
        continue
      }
    }

    if (line.match(/^---+$/) || line.match(/^\*\*\*+$/)) {
      content.push({ type: "horizontalRule" })
      i++
      continue
    }

    if (!line.trim()) {
      i++
      continue
    }

    const sharedMessageMatch = parseSharedMessageLine(line)
    if (sharedMessageMatch) {
      content.push({
        type: "sharedMessage",
        attrs: {
          messageId: sharedMessageMatch.messageId,
          streamId: sharedMessageMatch.streamId,
          authorName: sharedMessageMatch.authorName,
          ...(sharedMessageMatch.conversationId && { conversationId: sharedMessageMatch.conversationId }),
          authorId: "",
          actorType: "user",
          ...referencePinAttrs(sharedMessageMatch),
        },
      })
      i++
      continue
    }

    content.push({
      type: "paragraph",
      content: parseInlineMarkdown(line, options),
    })
    i++
  }

  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] }
}

function parseSharedMessageLine(
  line: string
): ({ authorName: string; streamId: string; messageId: string; conversationId?: string } & ReferencePin) | null {
  const match = line.match(
    /^Shared a message from \[((?:\\.|[^\]])+)\]\((shared-message:[\w\-/]+(?:\?[\w=&-]+)?)\)\s*$/
  )
  if (!match) return null
  const href = parseSharedMessageHref(match[2])
  if (!href) return null
  const authorName = match[1].replace(/\\([\]\\])/g, "$1")
  return { authorName, ...href }
}

function referencePinAttrs(pin: ReferencePin): ReferencePin {
  return {
    ...(pin.version != null && { version: pin.version }),
    ...(pin.range != null && { range: pin.range }),
  }
}

export function normalizeMarkdownTables(markdown: string): string {
  const lines = markdown.split("\n")
  const out: string[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith("```")) {
      inFence = !inFence
      out.push(line)
      continue
    }
    if (inFence) {
      out.push(line)
      continue
    }
    if (
      line.trim() === "" &&
      out.length > 0 &&
      isCollapsibleTableLine(out[out.length - 1]) &&
      i + 1 < lines.length &&
      isCollapsibleTableLine(lines[i + 1])
    ) {
      continue
    }
    out.push(line)
  }
  return out.join("\n")
}

function isCollapsibleTableLine(line: string): boolean {
  return isTableRowLine(line) || isTableSeparatorLine(line)
}

function isTableRowLine(line: string | undefined): boolean {
  if (!line) return false
  const trimmed = line.trim()
  if (!trimmed.includes("|")) return false
  if (isTableSeparatorLine(trimmed)) return false
  const hasOuterPipes = trimmed.startsWith("|") && trimmed.endsWith("|")
  const cells = splitTableRow(trimmed)
  const minCells = hasOuterPipes ? 1 : 2
  return cells.length >= minCells && cells.some((cell) => cell.length > 0)
}

function isTableSeparatorLine(line: string | undefined): boolean {
  if (!line) return false
  const trimmed = line.trim()
  if (!trimmed.startsWith("|") && !trimmed.startsWith("-") && !trimmed.startsWith(":")) return false
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "")
  const cells = body.split("|")
  if (cells.length < 1) return false
  return cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell))
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim()
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "")
  const cells: string[] = []
  let current = ""
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "\\" && body[i + 1] === "|") {
      current += "|"
      i++
      continue
    }
    if (ch === "|") {
      cells.push(current.trim())
      current = ""
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function parseTableBlock(
  lines: string[],
  startIndex: number,
  options: ParseOptions
): { node: JSONContent; nextIndex: number } | null {
  const headerLine = lines[startIndex]
  const separatorLine = lines[startIndex + 1]
  if (!isTableRowLine(headerLine) || !isTableSeparatorLine(separatorLine)) {
    return null
  }
  const headerCells = splitTableRow(headerLine)
  const columnCount = headerCells.length
  if (columnCount === 0) return null
  const separatorCells = splitTableRow(separatorLine)
  if (separatorCells.length !== columnCount) return null

  const bodyRows: string[][] = []
  let i = startIndex + 2
  while (i < lines.length && isTableRowLine(lines[i])) {
    const cells = splitTableRow(lines[i])
    while (cells.length < columnCount) cells.push("")
    if (cells.length > columnCount) cells.length = columnCount
    bodyRows.push(cells)
    i++
  }

  const tableRows: JSONContent[] = []
  tableRows.push({
    type: "tableRow",
    content: headerCells.map((cellText) => buildTableCell("tableHeader", cellText, options)),
  })
  for (const row of bodyRows) {
    tableRows.push({
      type: "tableRow",
      content: row.map((cellText) => buildTableCell("tableCell", cellText, options)),
    })
  }

  return {
    node: { type: "table", content: tableRows },
    nextIndex: i,
  }
}

function buildTableCell(type: "tableHeader" | "tableCell", text: string, options: ParseOptions): JSONContent {
  const segments = text.split(/<br\s*\/?>/i)
  const paragraphs: JSONContent[] = segments.map((segment) => {
    const restored = segment.replace(/&lt;br\s*\/?&gt;/gi, "<br>")
    const inline = parseInlineMarkdown(restored, options).map((node) =>
      node.type === "math"
        ? { ...node, attrs: { ...node.attrs, tex: unescapeTableCellTex(String(node.attrs?.tex ?? "")) } }
        : node
    )
    return inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" }
  })
  return {
    type,
    attrs: { colspan: 1, rowspan: 1, colwidth: null },
    content: paragraphs.length > 0 ? paragraphs : [{ type: "paragraph" }],
  }
}

function parseActorPointer(
  url: string,
  label: string,
  allowMentions: boolean,
  allowChannels: boolean
): JSONContent | null {
  const pointer = parseMentionPointerHref(url)
  if (!pointer) return null
  if (pointer.kind === "channel") {
    const slug = stripMentionSigil(label, "#")
    return allowChannels && slug ? { type: "channelLink", attrs: { id: pointer.id, slug } } : null
  }
  const slug = stripMentionSigil(label, "@")
  return allowMentions && slug
    ? { type: "mention", attrs: { id: pointer.id, slug, mentionType: pointer.mentionType } }
    : null
}

function stripMentionSigil(label: string, sigil: string): string {
  const text = unescapeMarkdownLinkText(label)
  return text.startsWith(sigil) ? text.slice(sigil.length) : text
}

function tokenizeBalancedLinkDestinations(
  text: string,
  hrefByToken: Map<string, string>
): {
  text: string
  hrefByToken: Map<string, string>
} {
  const linkStart = /\[([^\]]+)\]\(/g
  const replacements: Array<{ start: number; end: number; label: string; href: string; token: string }> = []
  const reservedTokens = new Set(hrefByToken.keys())
  let match: RegExpExecArray | null

  while ((match = linkStart.exec(text)) !== null) {
    const hrefStart = match.index + match[0].length
    let depth = 0
    let hrefEnd = -1

    for (let i = hrefStart; i < text.length; i++) {
      if (text[i] === "(") {
        depth++
      } else if (text[i] === ")") {
        if (depth === 0) {
          hrefEnd = i
          break
        }
        depth--
      }
    }

    if (hrefEnd === -1) break
    const href = text.slice(hrefStart, hrefEnd)
    if (
      href.startsWith("attachment:") ||
      href.startsWith("memo:") ||
      href.startsWith("doc:") ||
      hrefByToken.has(href)
    ) {
      linkStart.lastIndex = hrefEnd + 1
      continue
    }

    let tokenIndex = hrefByToken.size + replacements.length
    let token = `\uE000${tokenIndex}\uE001`
    while (text.includes(token) || reservedTokens.has(token)) {
      tokenIndex++
      token = `\uE000${tokenIndex}\uE001`
    }
    reservedTokens.add(token)
    replacements.push({
      start: match.index,
      end: hrefEnd + 1,
      label: match[1],
      href,
      token,
    })
    linkStart.lastIndex = hrefEnd + 1
  }

  if (replacements.length === 0) return { text, hrefByToken }

  let cursor = 0
  let tokenized = ""
  for (const replacement of replacements) {
    tokenized += text.slice(cursor, replacement.start)
    tokenized += `[${replacement.label}](${replacement.token})`
    hrefByToken.set(replacement.token, replacement.href)
    cursor = replacement.end
  }
  tokenized += text.slice(cursor)

  return { text: tokenized, hrefByToken }
}

function joinHardBreaks(lines: string[]): string[] {
  const joined: string[] = []
  let inFence = false
  let broken = false
  for (const line of lines) {
    const fence = /^(> )?```/.test(line)
    if (inFence) {
      if (fence) inFence = false
      joined.push(line)
      continue
    }
    const { text, hardBreak } = readLineEnd(line)
    const continuation = broken && joined.at(-1)!.startsWith(">") ? text.replace(/^>\s?/, "") : text
    if (broken && !fence && (continuation.length > 0 || hardBreak)) {
      joined[joined.length - 1] += HARD_BREAK_TOKEN + continuation
    } else {
      if (broken) joined[joined.length - 1] += "\\"
      if (fence) inFence = true
      joined.push(fence ? line : text)
    }
    broken = !fence && hardBreak
  }
  if (broken) joined[joined.length - 1] += "\\"
  return joined
}

function splitHardBreaks(node: JSONContent): JSONContent[] {
  if (node.type !== "text" || !node.text?.includes(HARD_BREAK_TOKEN)) return [node]
  return node.text
    .split(HARD_BREAK_TOKEN)
    .flatMap((text, index): JSONContent[] => [
      ...(index > 0 ? [{ type: "hardBreak" }] : []),
      ...(text ? [{ ...node, text }] : []),
    ])
}

function parseInlineMarkdown(text: string, options: ParseOptions = {}): JSONContent[] {
  return parseInlineTokens(text, options)
    .flatMap(splitHardBreaks)
    .flatMap((node) => {
      const parts = node.type === "text" && node.text ? splitMathTokens(node.text) : null
      if (!parts) return [node]
      return parts
        .filter((part) => "tex" in part || part.text)
        .map((part) =>
          "tex" in part
            ? { type: "math", attrs: { tex: part.tex, display: part.display } }
            : { ...node, text: part.text }
        )
    })
}

function parseInlineTokens(text: string, options: ParseOptions = {}): JSONContent[] {
  if (!text) return []

  const result: JSONContent[] = []
  const { getMentionType, getEmoji } = options
  const allowMentions = options.enableMentions ?? true
  const allowChannels = options.enableChannels ?? true
  const allowSlashCommands = options.enableSlashCommands ?? true
  const allowEmoji = options.enableEmoji ?? true
  const emojiAsText = options.emojiAsText ?? false

  const lookupMentionType: MentionTypeLookup =
    getMentionType ??
    ((slug): "user" | "persona" | "bot" | "broadcast" | "me" | null => {
      if (slug === "here" || slug === "channel") return "broadcast"
      return "user"
    })

  const commandMatch = allowSlashCommands ? text.match(/^(\s*)(\/)([\w-]+)(?=\s|$)/) : null
  const commandIsKnown = commandMatch ? (options.isKnownCommand?.(commandMatch[3]) ?? true) : false
  let processText = text
  if (commandMatch && commandIsKnown) {
    if (commandMatch[1]) {
      result.push({ type: "text", text: commandMatch[1] })
    }
    result.push({
      type: "slashCommand",
      attrs: { name: commandMatch[3] },
    })
    processText = text.slice(commandMatch[0].length)
  }

  const tokenizedLinks = tokenizeBalancedLinkDestinations(processText, options.balancedLinkHrefs ?? new Map())
  processText = tokenizedLinks.text
  options = { ...options, balancedLinkHrefs: tokenizedLinks.hrefByToken }
  const inlinePattern = new RegExp(INLINE_MARKDOWN_PATTERN, "g")

  let lastIndex = 0
  let match

  while ((match = inlinePattern.exec(processText)) !== null) {
    if (match.index > lastIndex) {
      result.push({ type: "text", text: processText.slice(lastIndex, match.index) })
    }

    if (match[1]) {
      const displayText = unescapeMarkdownLinkText(match[2])
      const attachmentId = match[3]
      const metadata = parseAttachmentMetadata(match[4])
      const imageMatch = displayText.match(/^Image #(\d+)$/)
      const imageIndex = imageMatch ? parseInt(imageMatch[1], 10) : null
      const isImage = imageIndex !== null
      result.push({
        type: "attachmentReference",
        attrs: {
          id: attachmentId,
          filename: metadata.filename ?? (isImage ? "" : displayText),
          mimeType: metadata.mimeType ?? (isImage ? "image/unknown" : "application/octet-stream"),
          sizeBytes: metadata.sizeBytes,
          status: "uploaded",
          imageIndex,
          error: null,
          display: metadata.display ?? "pill",
        },
      })
    } else if (match[5]) {
      const title = unescapeMarkdownLinkText(match[6])
      const memoId = match[7]
      result.push({ type: "memoEmbed", attrs: { memoId, title } })
    } else if (match[8]) {
      const title = unescapeMarkdownLinkText(match[9])
      result.push({ type: "docEmbed", attrs: { docId: match[10], blockId: match[11] ?? null, title } })
    } else if (match[12]) {
      const linkText = match[13]
      const linkUrl = tokenizedLinks.hrefByToken.get(match[14]) ?? match[14]
      const giphyHref = parseGiphyHref(linkUrl)
      if (giphyHref) {
        const attrs: { giphyUrl: string; title: string; width?: number; height?: number } = {
          giphyUrl: giphyHref.giphyUrl,
          title: linkText,
        }
        if (giphyHref.width && giphyHref.height) {
          attrs.width = giphyHref.width
          attrs.height = giphyHref.height
        }
        result.push({ type: "giphyEmbed", attrs })
        lastIndex = match.index + match[0].length
        continue
      }
      const actorNode = parseActorPointer(linkUrl, linkText, allowMentions, allowChannels)
      if (actorNode) {
        result.push(actorNode)
        lastIndex = match.index + match[0].length
        continue
      }
      const innerContent = parseInlineTokens(linkText, {
        ...options,
        enableMentions: false,
        enableChannels: false,
      })
      for (const node of innerContent) {
        result.push({
          ...node,
          marks: [...(node.marks || []), { type: "link", attrs: { href: linkUrl } }],
        })
      }
    } else if (match[15]) {
      const boldItalicText = match[16]
      const innerContent = parseInlineTokens(boldItalicText, options)
      for (const node of innerContent) {
        result.push({
          ...node,
          marks: [...(node.marks || []), { type: "bold" }, { type: "italic" }],
        })
      }
    } else if (match[17]) {
      const boldText = match[18]
      const innerContent = parseInlineTokens(boldText, options)
      for (const node of innerContent) {
        result.push({
          ...node,
          marks: [...(node.marks || []), { type: "bold" }],
        })
      }
    } else if (match[19]) {
      const italicText = match[20]
      const innerContent = parseInlineTokens(italicText, options)
      for (const node of innerContent) {
        result.push({
          ...node,
          marks: [...(node.marks || []), { type: "italic" }],
        })
      }
    } else if (match[21]) {
      const strikeText = match[22]
      const innerContent = parseInlineTokens(strikeText, options)
      for (const node of innerContent) {
        result.push({
          ...node,
          marks: [...(node.marks || []), { type: "strike" }],
        })
      }
    } else if (match[23]) {
      result.push({
        type: "text",
        text: match[24],
        marks: [{ type: "code" }],
      })
    } else if (match[25]) {
      const slug = match[26]
      const mentionType = allowMentions ? lookupMentionType(slug) : null
      if (mentionType) {
        result.push({
          type: "mention",
          attrs: { id: slug, slug, mentionType },
        })
      } else {
        result.push({ type: "text", text: match[0] })
      }
    } else if (match[27]) {
      const slug = match[28]
      if (allowChannels && (options.isKnownChannel?.(slug) ?? true)) {
        result.push({
          type: "channelLink",
          attrs: { id: slug, slug },
        })
      } else {
        result.push({ type: "text", text: match[0] })
      }
    } else if (match[29]) {
      const shortcode = match[30]
      const emoji = allowEmoji ? getEmoji?.(shortcode) : null
      if (allowEmoji && emoji) {
        if (emojiAsText) {
          result.push({ type: "text", text: emoji })
          lastIndex = match.index + match[0].length
          continue
        }

        result.push({
          type: "emoji",
          attrs: { shortcode, emoji },
        })
      } else {
        result.push({ type: "text", text: match[0] })
      }
    }

    lastIndex = match.index + match[0].length
  }

  if (lastIndex < processText.length) {
    result.push({ type: "text", text: processText.slice(lastIndex) })
  }

  return result.length ? result : [{ type: "text", text }]
}
