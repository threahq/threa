import { ESLint, type Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import threaPlugin from "../threa-plugin.js"
import { OXLINT_JS_PLUGINS, REPO_ROOT, runOxlint } from "./oxlint"

export const LINTED_FILES = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"

export interface CountViolationsOptions {
  engine: "eslint" | "oxlint"
  rule: string
  globs: string[]
  ignores?: string[]
  ruleOptions?: unknown[]
  allowInlineConfig?: boolean
}

export async function countViolations(options: CountViolationsOptions): Promise<Record<string, number>> {
  return options.engine === "eslint" ? countWithEslint(options) : countWithOxlint(options)
}

async function countWithEslint({
  rule,
  globs,
  ignores = [],
  ruleOptions = [],
  allowInlineConfig = true,
}: CountViolationsOptions): Promise<Record<string, number>> {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: true,
    allowInlineConfig,
    overrideConfig: [
      ...(ignores.length > 0 ? [{ ignores }] : []),
      {
        files: [LINTED_FILES],
        languageOptions: {
          parser: tsParser as Linter.Parser,
          parserOptions: { ecmaVersion: "latest", sourceType: "module" },
        },
        plugins: { threa: threaPlugin },
        rules: { [rule]: ["error", ...ruleOptions] as Linter.RuleEntry },
      },
    ],
  })
  const counts: Record<string, number> = {}
  for (const result of await eslint.lintFiles(globs)) {
    const fatal = result.messages.find((message) => message.fatal)
    if (fatal) throw new Error(`${result.filePath} failed to parse: ${fatal.message}`)
    const count = result.messages.filter((message) => message.ruleId === rule).length
    if (count > 0) counts[path.relative(REPO_ROOT, result.filePath)] = count
  }
  return counts
}

async function countWithOxlint({
  rule,
  globs,
  ignores = [],
  ruleOptions = [],
  allowInlineConfig = true,
}: CountViolationsOptions): Promise<Record<string, number>> {
  if (!allowInlineConfig) {
    throw new Error(`oxlint cannot ignore inline disable directives; count ${rule} with the eslint engine instead.`)
  }
  const files = expandGlobs(globs, ignores)
  const configDir = await mkdtemp(path.join(tmpdir(), "threa-ratchet-"))
  try {
    const configPath = path.join(configDir, "oxlint.config.json")
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: [],
        categories: { correctness: "off" },
        jsPlugins: OXLINT_JS_PLUGINS,
        rules: { [rule]: ["error", ...ruleOptions] },
      })
    )
    const { diagnostics } = runOxlint(configPath, files, REPO_ROOT)
    const unparsed = diagnostics.find((diagnostic) => diagnostic.rule === null)
    if (unparsed) throw new Error(`${unparsed.file} produced a diagnostic with no rule, usually a parse error.`)
    const counts: Record<string, number> = {}
    for (const diagnostic of diagnostics) {
      if (diagnostic.rule !== rule) continue
      const relative = path.relative(REPO_ROOT, diagnostic.file)
      counts[relative] = (counts[relative] ?? 0) + 1
    }
    return counts
  } finally {
    await rm(configDir, { recursive: true, force: true })
  }
}

function expandGlobs(globs: string[], ignores: string[]): string[] {
  const linted = new Bun.Glob(LINTED_FILES)
  const ignored = ignores.map((pattern) => new Bun.Glob(pattern))
  const files = new Set<string>()
  for (const pattern of globs) {
    let matched = false
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: REPO_ROOT })) {
      matched = true
      if (linted.match(file) && !ignored.some((glob) => glob.match(file))) files.add(file)
    }
    if (!matched) throw new Error(`No files matching '${pattern}' were found.`)
  }
  return [...files].sort()
}

export function ratchetOffences(found: Record<string, number>, allowlist: Record<string, number>): string[] {
  return [...new Set([...Object.keys(found), ...Object.keys(allowlist)])]
    .sort()
    .filter((file) => (found[file] ?? 0) !== (allowlist[file] ?? 0))
    .map((file) => `${file}: allowed ${allowlist[file] ?? 0}, found ${found[file] ?? 0}`)
}
