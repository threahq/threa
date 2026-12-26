import ts from "typescript"

const TOOL_DIRECTIVE =
  /^(?:\/\/\/?|\/\*+|#)\s*(?:eslint|oxlint|@ts-|prettier-ignore|biome-ignore|(?:istanbul|c8|v8) ignore|@jsx|@vite-ignore|webpack[A-Z]\w*\s*:|[#@]__PURE__|[#@] sourceMappingURL|@vitest-environment|@jest-environment|@refresh reset|INV-\d+-allow:|<reference |<amd-|shellcheck |syntax=|escape=|yaml-language-server:|stylelint-)|^\/\*\s*globals?\s/
const EMBEDDED_LANGUAGE_TAG = /^\/\*\s*(?:GraphQL|graphql|gql|sql|SQL|html|css)\s*\*\/$/
const JS_TYPE_ANNOTATION = /^\/\*\*\s*@(?:type|typedef|satisfies|param\s*\{|returns?\s*\{|template|import)\b/
const LICENSE = /^(?:\/\/|\/\*+|#)[\s*]*(?:copyright\b|spdx-license-identifier:)|^\/\*!/i

export type Language = "ts" | "sql" | "css" | "hash" | "html" | "astro"

export interface CommentSpan {
  start: number
  end: number
  text: string
}

export function languageOf(path: string): Language | null {
  if (/(?:^|\/)\.terraform\.lock\.hcl$/.test(path)) return null
  if (/\.(?:[cm]?[jt]sx?)$/.test(path) && !path.endsWith(".d.ts")) return "ts"
  if (path.endsWith(".sql")) return "sql"
  if (path.endsWith(".css")) return "css"
  if (path.endsWith(".html")) return "html"
  if (path.endsWith(".astro")) return "astro"
  if (/\.(?:ya?ml|toml|sh|tf|hcl)$/.test(path) || /(?:^|\/)Dockerfile(?:\.[\w-]+)?$/.test(path)) return "hash"
  return null
}

export function isKeptComment(text: string, opts: { line: number; javascript: boolean }): boolean {
  if (opts.line === 1 && text.startsWith("#!")) return true
  if (TOOL_DIRECTIVE.test(text.trimStart()) || EMBEDDED_LANGUAGE_TAG.test(text.trim())) return true
  if (LICENSE.test(text)) return true
  if (opts.javascript && JS_TYPE_ANNOTATION.test(text)) return true
  return false
}

function isExportedApi(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if (ts.isSourceFile(current)) return false
    const modifiers = ts.canHaveModifiers(current) ? ts.getModifiers(current) : undefined
    if (modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return true
    if (ts.isExportAssignment(current) || ts.isExportDeclaration(current)) return true
  }
  return false
}

function tsComments(path: string, src: string, publishedApi: boolean): CommentSpan[] {
  const javascript = /\.[cm]?jsx?$/.test(path)
  let kind = javascript ? ts.ScriptKind.JSX : ts.ScriptKind.TS
  if (path.endsWith(".tsx")) kind = ts.ScriptKind.TSX
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, kind)
  const ranges = new Map<number, ts.CommentRange>()
  const keepTsdoc = new Set<number>()
  const jsxText: Array<[number, number]> = []
  const emptyJsxExpressions: Array<[number, number]> = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) jsxText.push([node.pos, node.end])
    if (ts.isJsxExpression(node) && !node.expression) emptyJsxExpressions.push([node.getStart(sf), node.end])
    for (const r of ts.getLeadingCommentRanges(src, node.pos) ?? []) ranges.set(r.pos, r)
    for (const r of ts.getTrailingCommentRanges(src, node.end) ?? []) ranges.set(r.pos, r)
    if (publishedApi && "jsDoc" in node && Array.isArray(node.jsDoc) && isExportedApi(node)) {
      for (const doc of node.jsDoc as ts.JSDoc[]) keepTsdoc.add(doc.pos)
    }
    for (const child of node.getChildren(sf)) visit(child)
  }
  visit(sf)
  const spans: CommentSpan[] = []
  for (const r of [...ranges.values()].sort((a, b) => a.pos - b.pos)) {
    if (jsxText.some(([start, end]) => r.pos >= start && r.pos < end)) continue
    const text = src.slice(r.pos, r.end)
    const line = sf.getLineAndCharacterOfPosition(r.pos).line + 1
    if (keepTsdoc.has(r.pos) || isKeptComment(text, { line, javascript })) continue
    const [start, end] = emptyJsxExpressions.find(
      ([open, close]) =>
        open < r.pos &&
        r.end < close &&
        src.slice(open + 1, r.pos).trim() === "" &&
        src.slice(r.end, close - 1).trim() === ""
    ) ?? [r.pos, r.end]
    spans.push({ start, end, text: src.slice(start, end) })
  }
  return spans
}

function scanComments(src: string, syntax: { block: [string, string][]; quotes: string[] }): CommentSpan[] {
  const spans: CommentSpan[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (syntax.quotes.includes(ch)) {
      i++
      while (i < src.length && src[i] !== ch) i += src[i] === "\\" ? 2 : 1
      i++
      continue
    }
    const block = syntax.block.find(([open]) => src.startsWith(open, i))
    if (block) {
      const end = src.indexOf(block[1], i + block[0].length)
      const stop = end === -1 ? src.length : end + block[1].length
      spans.push({ start: i, end: stop, text: src.slice(i, stop) })
      i = stop
      continue
    }
    i++
  }
  return spans
}

interface SqlSegment {
  kind: "comment" | "literal" | "space" | "code"
  start: number
  end: number
}

const SQL_IDENTIFIER_CHAR = /[\w$\u0080-\uffff]/
const SQL_PUNCTUATION = /[(),;[\]]/
const SQL_DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/

function sqlSegments(src: string): SqlSegment[] {
  const segments: SqlSegment[] = []
  const push = (kind: SqlSegment["kind"], start: number, end: number) => {
    const last = segments.at(-1)
    if (kind === "code" && last?.kind === "code" && last.end === start) last.end = end
    else segments.push({ kind, start, end })
  }
  const identifierCharAt = (index: number) => index >= 0 && SQL_IDENTIFIER_CHAR.test(src[index])
  let i = 0
  while (i < src.length) {
    const start = i
    const ch = src[i]
    const dollarTag = ch === "$" && !identifierCharAt(i - 1) ? SQL_DOLLAR_TAG.exec(src.slice(i, i + 128))?.[0] : null
    if (/\s/.test(ch)) {
      while (i < src.length && /\s/.test(src[i])) i++
      push("space", start, i)
    } else if (src.startsWith("--", i)) {
      const newline = src.indexOf("\n", i)
      i = newline === -1 ? src.length : newline
      push("comment", start, i)
    } else if (src.startsWith("/*", i)) {
      let depth = 0
      do {
        if (src.startsWith("/*", i)) {
          depth++
          i += 2
        } else if (src.startsWith("*/", i)) {
          depth--
          i += 2
        } else i++
      } while (depth > 0 && i < src.length)
      push("comment", start, i)
    } else if (ch === "'" || ch === '"') {
      const backslashEscapes = ch === "'" && /[Ee]/.test(src[i - 1] ?? "") && !identifierCharAt(i - 2)
      i++
      while (i < src.length) {
        if (backslashEscapes && src[i] === "\\") i += 2
        else if (src[i] === ch && src[i + 1] === ch) i += 2
        else if (src[i] === ch) break
        else i++
      }
      i = Math.min(i + 1, src.length)
      push("literal", start, i)
    } else if (dollarTag) {
      const close = src.indexOf(dollarTag, i + dollarTag.length)
      i = close === -1 ? src.length : close + dollarTag.length
      push("literal", start, i)
    } else {
      i++
      push("code", start, i)
    }
  }
  return segments
}

function sqlComments(src: string): CommentSpan[] {
  return sqlSegments(src)
    .filter((segment) => segment.kind === "comment")
    .map(({ start, end }) => ({ start, end, text: src.slice(start, end) }))
}

function hashComments(src: string): CommentSpan[] {
  const spans: CommentSpan[] = []
  let offset = 0
  let inBlockScalar = -1
  let heredoc: RegExp | null = null
  for (const line of src.split("\n")) {
    const indent = line.length - line.trimStart().length
    const trimmed = line.trimStart()
    if (inBlockScalar >= 0 && trimmed !== "" && indent <= inBlockScalar) inBlockScalar = -1
    const isContent = heredoc !== null || inBlockScalar >= 0
    if (heredoc?.test(line)) heredoc = null
    if (isContent) {
      offset += line.length + 1
      continue
    }
    if (trimmed.startsWith("#")) {
      spans.push({ start: offset + indent, end: offset + line.length, text: trimmed })
    } else {
      const unquoted = stripQuoted(line)
      const match = /\s#\s.*$/.exec(unquoted)
      if (match)
        spans.push({ start: offset + match.index + 1, end: offset + line.length, text: line.slice(match.index + 1) })
      if (/:\s*[|>][-+]?\d?\s*$/.test(unquoted.slice(0, match?.index))) inBlockScalar = indent
      const at = unquoted.replace(/<<</g, "   ").indexOf("<<")
      const marker = at === -1 ? null : /^<<-?\s*(["']?)(\w+)\1/.exec(line.slice(at))
      if (marker) heredoc = new RegExp(`^\\s*${marker[2]}\\s*$`)
    }
    offset += line.length + 1
  }
  return spans
}

function stripQuoted(line: string): string {
  return line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|\$\{[^}]*\}|\$\([^)]*\)/g, (m) => " ".repeat(m.length))
}

function astroComments(path: string, src: string): CommentSpan[] {
  const fence = /^---\n([\s\S]*?)\n---\n/.exec(src)
  const spans: CommentSpan[] = []
  let templateStart = 0
  if (fence) {
    const offset = 4
    for (const span of tsComments(`${path}.ts`, fence[1], false)) {
      spans.push({ start: span.start + offset, end: span.end + offset, text: span.text })
    }
    templateStart = fence[0].length
  }
  for (const span of scanComments(src.slice(templateStart), {
    block: [
      ["<!--", "-->"],
      ["{/*", "*/}"],
    ],
    quotes: [],
  })) {
    spans.push({ start: span.start + templateStart, end: span.end + templateStart, text: span.text })
  }
  return spans
}

export function findComments(path: string, src: string, publishedApi: boolean): CommentSpan[] {
  const language = languageOf(path)
  const keepLine = (span: CommentSpan) => {
    const line = src.slice(0, span.start).split("\n").length
    return !isKeptComment(span.text, { line, javascript: false })
  }
  switch (language) {
    case "ts":
      return tsComments(path, src, publishedApi)
    case "sql":
      return sqlComments(src).filter(keepLine)
    case "css":
      return scanComments(src, { block: [["/*", "*/"]], quotes: ["'", '"'] }).filter(keepLine)
    case "html":
      return scanComments(src, { block: [["<!--", "-->"]], quotes: [] }).filter(keepLine)
    case "hash":
      return hashComments(src).filter(keepLine)
    case "astro":
      return astroComments(path, src).filter(keepLine)
    default:
      return []
  }
}

export function stripComments(src: string, spans: CommentSpan[]): string {
  let out = src
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    const { start, end } = span
    const lineStart = out.lastIndexOf("\n", start - 1) + 1
    const lineEndIdx = out.indexOf("\n", end)
    const lineEnd = lineEndIdx === -1 ? out.length : lineEndIdx
    const before = out.slice(lineStart, start)
    const after = out.slice(end, lineEnd)
    if (before.trim() === "" && after.trim() === "") {
      out = out.slice(0, lineStart) + out.slice(lineEndIdx === -1 ? lineEnd : lineEnd + 1)
    } else if (after.trim() === "") {
      out = out.slice(0, lineStart + before.trimEnd().length) + out.slice(lineEnd)
    } else if (before.trim() === "") {
      out = out.slice(0, start) + out.slice(end).replace(/^[ \t]+/, "")
    } else {
      const left = out.slice(0, start).replace(/[ \t]+$/, "")
      const right = out.slice(end).replace(/^[ \t]+/, "")
      const joint = span.text.startsWith("{") || /[([{]$/.test(left) || /^[)\]},;]/.test(right) ? "" : " "
      out = left + joint + right
    }
  }
  return out
}

export function sqlExecutableText(sql: string): string {
  let text = ""
  let separated = false
  for (const segment of sqlSegments(sql)) {
    if (segment.kind === "comment" || segment.kind === "space") {
      separated = true
      continue
    }
    const code = sql.slice(segment.start, segment.end)
    if (separated && text && !SQL_PUNCTUATION.test(text.at(-1)!) && !SQL_PUNCTUATION.test(code[0])) text += " "
    separated = false
    text += code
  }
  return text
}
