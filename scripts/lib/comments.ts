import ts from "typescript"

const TOOL_DIRECTIVE =
  /^(?:\/\/\/?|\/\*+|#)\s*(?:eslint|oxlint|@ts-|prettier-ignore|biome-ignore|istanbul |c8 |v8 |global |@jsx|@vite-ignore|webpack|[#@]__PURE__|[#@] sourceMappingURL|@vitest-environment|@jest-environment|@refresh |INV-\d+-allow:|<reference |<amd|shellcheck |syntax=|escape=|yaml-language-server:|stylelint-|tailwind)/
const EMBEDDED_LANGUAGE_TAG = /^\/\*\s*(?:GraphQL|graphql|gql|sql|SQL|html|css)\s*\*\/$/
const JS_TYPE_ANNOTATION = /^\/\*\*\s*@(?:type|typedef|satisfies|param\s*\{|returns?\s*\{|template|import)\b/
const LICENSE = /\b(?:copyright|spdx-license-identifier)\b|^\/\*!/i

export type Language = "ts" | "sql" | "css" | "hash" | "html" | "astro"

export interface CommentSpan {
  start: number
  end: number
  text: string
}

export function languageOf(path: string): Language | null {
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
  const visit = (node: ts.Node) => {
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
    const text = src.slice(r.pos, r.end)
    const line = sf.getLineAndCharacterOfPosition(r.pos).line + 1
    if (keepTsdoc.has(r.pos) || isKeptComment(text, { line, javascript })) continue
    spans.push({ start: r.pos, end: r.end, text })
  }
  return spans
}

export function scanComments(
  src: string,
  syntax: { line?: string[]; block?: [string, string][]; quotes: string[]; dollar?: boolean }
): CommentSpan[] {
  const spans: CommentSpan[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (syntax.quotes.includes(ch)) {
      i++
      while (i < src.length && src[i] !== ch) i += src[i] === "\\" && ch !== "'" ? 2 : 1
      i++
      continue
    }
    if (syntax.dollar && ch === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(src.slice(i, i + 64))
      if (tag) {
        const close = src.indexOf(tag[0], i + tag[0].length)
        i = close === -1 ? src.length : close + tag[0].length
        continue
      }
    }
    const line = syntax.line?.find((m) => src.startsWith(m, i))
    if (line) {
      const end = src.indexOf("\n", i)
      const stop = end === -1 ? src.length : end
      spans.push({ start: i, end: stop, text: src.slice(i, stop) })
      i = stop
      continue
    }
    const block = syntax.block?.find(([open]) => src.startsWith(open, i))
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

function hashComments(src: string): CommentSpan[] {
  const spans: CommentSpan[] = []
  let offset = 0
  let inBlockScalar = -1
  for (const line of src.split("\n")) {
    const indent = line.length - line.trimStart().length
    const trimmed = line.trimStart()
    if (inBlockScalar >= 0 && trimmed !== "" && indent <= inBlockScalar) inBlockScalar = -1
    if (trimmed.startsWith("#")) {
      spans.push({ start: offset + indent, end: offset + line.length, text: trimmed })
    } else if (inBlockScalar < 0) {
      const match = /\s#\s.*$/.exec(stripQuoted(line))
      if (match)
        spans.push({ start: offset + match.index + 1, end: offset + line.length, text: line.slice(match.index + 1) })
      if (/:\s*[|>][-+]?\s*$/.test(line)) inBlockScalar = indent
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
      return scanComments(src, { line: ["--"], block: [["/*", "*/"]], quotes: ["'", '"'], dollar: true }).filter(
        keepLine
      )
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
    let start = span.start
    let end = span.end
    if (out[start - 1] === "{" && out[end] === "}" && span.text.startsWith("/*")) {
      start--
      end++
    }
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
      out = out.slice(0, start).replace(/[ \t]+$/, " ") + out.slice(end).replace(/^[ \t]+/, "")
    }
  }
  return out
}

export function sqlExecutableText(sql: string): string {
  const spans = scanComments(sql, { line: ["--"], block: [["/*", "*/"]], quotes: ["'", '"'], dollar: true })
  return stripComments(sql, spans).replace(/\s+/g, " ").trim()
}
