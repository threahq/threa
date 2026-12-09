export function stripMarkdownToInline(md: string, toEmoji?: (shortcode: string) => string | null): string {
  return resolveEmojiShortcodes(stripMarkdown(md).replace(/\n+/g, " "), toEmoji)
}

export function resolveEmojiShortcodes(text: string, toEmoji?: (shortcode: string) => string | null): string {
  if (!toEmoji) return text
  return text.replace(/:([a-z0-9_+-]+):/g, (match, shortcode) => toEmoji(shortcode) ?? match)
}

export function readLineEnd(line: string): { text: string; hardBreak: boolean } {
  const run = line.length - line.replace(/\\+$/, "").length
  return { text: line.slice(0, line.length - run) + "\\".repeat(Math.floor(run / 2)), hardBreak: run % 2 === 1 }
}

export function markdownLines(md: string): string[] {
  return md.split("\n").map((line) => readLineEnd(line).text)
}

const FENCE_RE = /```[\s\S]*?```/g

function fenceBody(fence: string): string {
  return fence.split("\n").slice(1, -1).join("\n")
}

export function stripMarkdown(md: string): string {
  return stripBlocks(md.replace(FENCE_RE, fenceBody)).trim()
}

export function stripMarkdownKeepingCode(md: string): string {
  let out = ""
  let last = 0
  for (const match of md.matchAll(FENCE_RE)) {
    out += stripBlocks(md.slice(last, match.index)) + fenceBody(match[0])
    last = match.index + match[0].length
  }
  return (out + stripBlocks(md.slice(last))).trim()
}

function stripBlocks(md: string): string {
  return md
    .replace(/\\\n/g, "\n")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, "$1")
    .replace(/(^|[^A-Za-z0-9_])_{1,3}([^_\n]+?)_{1,3}(?![A-Za-z0-9_])/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^(?:>[ \t]?)+/gm, "")
    .replace(/^---+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
}
