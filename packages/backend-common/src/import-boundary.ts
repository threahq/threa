import { readdirSync, readFileSync, statSync } from "node:fs"
import { builtinModules } from "node:module"
import { basename, dirname, join, relative, resolve, sep } from "node:path"

/** A package whose `src` may import only its own files, node and bun builtins, and `allowedPackages`. */
export interface ImportBoundary {
  packageRoot: string
  allowedPackages: readonly string[]
}

const BUILTINS = new Set(builtinModules)
// Matched against code with comments removed and prose literals emptied (see `withoutProse`), and statement-shaped,
// so a sentence never reads as an import. Type-only imports count: Bun's own import scanner drops them.
const SPECIFIERS = [
  /(?:^|;)\s*(?:import|export)\s+[\w\s{},*$]*?\bfrom\s*["']([^"'\s]+)["']/gm,
  /(?:^|;)\s*import\s*["']([^"'\s]+)["']/gm,
  /\b(?:import|require)\s*\(\s*["'`]([^"'`\s]+)["'`]\s*\)/g,
]
const REGEX_FOLLOWS = new Set(["", ..."(,=:[!&|?{};+-*%<>~^"])
// oxlint-disable-next-line threa/no-natural-language-regex -- JavaScript keywords that can precede a regex literal, not prose
const REGEX_FOLLOWS_KEYWORD = /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/

function regexMayStartAfter(code: string): boolean {
  let end = code.length
  while (end > 0 && /\s/.test(code[end - 1]!)) end--
  return REGEX_FOLLOWS.has(code.charAt(end - 1)) || REGEX_FOLLOWS_KEYWORD.test(code.slice(Math.max(0, end - 12), end))
}

/**
 * The source with comments removed and every string, template or regex literal that holds whitespace or a
 * substitution emptied. A module specifier never holds whitespace; prose always does.
 */
function withoutProse(source: string): string {
  let i = 0

  function literal(quote: string): string {
    let text = ""
    let prose = false
    i++
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") {
        text += source.slice(i, i + 2)
        i += 2
      } else if (quote !== "`" && source[i] === "\n") {
        break
      } else if (quote === "`" && source.startsWith("${", i)) {
        i += 2
        code(true)
        i++
        prose = true
      } else {
        text += source[i]
        i++
      }
    }
    i++
    return prose || /\s/.test(text) ? quote + quote : quote + text + quote
  }

  function skipRegex(): void {
    let inClass = false
    i++
    while (i < source.length && source[i] !== "\n") {
      const ch = source[i]
      if (ch === "\\") i++
      else if (ch === "[") inClass = true
      else if (ch === "]") inClass = false
      else if (ch === "/" && !inClass) break
      i++
    }
    i++
    while (/[a-z]/.test(source[i] ?? "")) i++
  }

  function code(untilClosingBrace: boolean): string {
    let out = ""
    let depth = 0
    while (i < source.length) {
      const ch = source[i]!
      const next = source[i + 1]
      if (ch === "/" && next === "/") {
        while (i < source.length && source[i] !== "\n") i++
      } else if (ch === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2)
        const stop = end === -1 ? source.length : end + 2
        out += source.slice(i, stop).replace(/[^\n]/g, "") || " "
        i = stop
      } else if (ch === '"' || ch === "'" || ch === "`") {
        out += literal(ch)
      } else if (ch === "/" && regexMayStartAfter(out)) {
        skipRegex()
        out += " "
      } else {
        if (untilClosingBrace && ch === "{") depth++
        if (untilClosingBrace && ch === "}" && depth-- === 0) return out
        out += ch
        i++
      }
    }
    return out
  }

  return code(false)
}

export function importSpecifiers(source: string): string[] {
  const code = withoutProse(source)
  return SPECIFIERS.flatMap((pattern) =>
    [...code.matchAll(pattern)].map((match) => ({ at: match.index, specifier: match[1]! }))
  )
    .sort((a, b) => a.at - b.at)
    .map((match) => match.specifier)
}

function collectSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return collectSourceFiles(full)
    return entry.endsWith(".ts") ? [full] : []
  })
}

export function importViolation(boundary: ImportBoundary, file: string, specifier: string): string | null {
  const { packageRoot, allowedPackages } = boundary
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier)
    return target === packageRoot || target.startsWith(packageRoot + sep)
      ? null
      : `resolves outside packages/${basename(packageRoot)}`
  }
  if (specifier.startsWith("apps/") || specifier.includes("/apps/")) return "reaches into apps/"
  if (specifier.startsWith("node:") || BUILTINS.has(specifier) || specifier.startsWith("bun:")) return null
  const allowed = allowedPackages.some((name) => specifier === name || specifier.startsWith(`${name}/`))
  return allowed ? null : "is not an allowed dependency"
}

/** Every import in the package's `src` that crosses the boundary, as `file: "specifier" reason`. */
export function importBoundaryViolations(boundary: ImportBoundary): string[] {
  return collectSourceFiles(join(boundary.packageRoot, "src")).flatMap((file) =>
    importSpecifiers(readFileSync(file, "utf8")).flatMap((specifier) => {
      const reason = importViolation(boundary, file, specifier)
      return reason ? [`${relative(boundary.packageRoot, file)}: "${specifier}" ${reason}`] : []
    })
  )
}
