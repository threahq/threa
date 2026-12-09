#!/usr/bin/env bun
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import ts from "typescript"
import { directModelIds } from "../packages/agent-runtime/src/ai/ai"
import { createModelRegistry } from "../packages/agent-runtime/src/ai/model-registry"
import { DECISIONS_MODEL_ID } from "../packages/memory/src/decisions-model"

const REPO_ROOT = resolve(import.meta.dir, "..")
const SOURCE_GLOBS = [
  "apps/*/src/**/*.{ts,tsx}",
  "packages/*/src/**/*.{ts,tsx}",
  "apps/backend/evals/**/*.{ts,tsx}",
  "scripts/**/*.ts",
]
const YAML_GLOBS = ["apps/backend/evals/**/*.yaml"]
const SKIPPED = [/\.(test|spec)\.tsx?$/, /(^|\/)tests?\//, /(^|\/)fixtures\//, /(^|\/)node_modules\//]
const REGISTRY_FILE = "packages/agent-runtime/src/ai/ai.ts"
const DOC_FILE = "docs/model-reference.md"
const DECISION_SECTION = "Decision Models"
const DIRECT_PROVIDERS_OFFERED_BY_REGISTRY = new Set(["subq"])

export interface ModelIdUse {
  file: string
  line: number
  id: string
}

export interface KnownModels {
  registryIds: string[]
  directIds: string[]
  decisionsModelId: string
}

const providerOf = (id: string) => id.slice(0, id.indexOf(":"))

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function modelIdPattern(known: KnownModels): RegExp {
  const providers = new Set([...known.registryIds, ...known.directIds, known.decisionsModelId].map(providerOf))
  const alternation = [...providers].sort().map(escapeRegExp).join("|")
  return new RegExp(`(?<![\\w:/.@-])(?:${alternation}):[a-z0-9][a-z0-9./_-]*(?![\\w./-])`, "g")
}

export function sourceModelIds(file: string, source: string, pattern: RegExp): ModelIdUse[] {
  if (!new RegExp(pattern.source).test(source)) return []
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const uses: ModelIdUse[] = []
  const anchored = new RegExp(`^(?:${pattern.source})$`)
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && anchored.test(node.text)) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
      uses.push({ file, line: line + 1, id: node.text })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return uses
}

export function yamlModelIds(file: string, text: string, pattern: RegExp): ModelIdUse[] {
  return text.split("\n").flatMap((raw, index) => {
    const line = raw.replace(/(^|\s)#.*$/, "")
    return [...line.matchAll(pattern)].map((match) => ({ file, line: index + 1, id: match[0] }))
  })
}

export function unknownModelIds(uses: ModelIdUse[], known: KnownModels): string[] {
  const allowed = new Set([...known.registryIds, ...known.directIds, known.decisionsModelId])
  return uses
    .filter(({ id }) => !allowed.has(id))
    .map(
      ({ file, line, id }) =>
        `${file}:${line} uses ${id}, which is neither in packages/agent-runtime/src/ai/models.yaml nor a direct price-table id in ${REGISTRY_FILE}`
    )
}

function headingsBySection(doc: string): Map<string, string[]> {
  const sections = new Map<string, string[]>()
  let section = ""
  for (const line of doc.split("\n")) {
    const sectionMatch = /^## (.+?)\s*$/.exec(line)
    if (sectionMatch) section = sectionMatch[1]!
    const headingMatch = /^### (\S+)\s*$/.exec(line)
    if (headingMatch) sections.set(section, [...(sections.get(section) ?? []), headingMatch[1]!])
  }
  return sections
}

export function registryProblems(known: KnownModels, doc: string): string[] {
  const problems: string[] = []
  const directProviders = new Set(known.directIds.map(providerOf))
  for (const id of known.registryIds) {
    const provider = providerOf(id)
    if (directProviders.has(provider) && !DIRECT_PROVIDERS_OFFERED_BY_REGISTRY.has(provider)) {
      problems.push(
        `models.yaml offers ${id}, a direct-provider id: the persona picker would offer a model production cannot run. Use its openrouter: id.`
      )
    }
  }

  const sections = headingsBySection(doc)
  const decisionHeadings = sections.get(DECISION_SECTION) ?? []
  const modelHeadings = new Set([...sections].flatMap(([name, ids]) => (name === DECISION_SECTION ? [] : ids)))
  const registry = new Set(known.registryIds)
  for (const id of registry) {
    if (!modelHeadings.has(id)) problems.push(`${DOC_FILE} has no "### ${id}" heading for this models.yaml entry`)
  }
  for (const id of modelHeadings) {
    if (!registry.has(id)) problems.push(`${DOC_FILE} documents "### ${id}", which models.yaml does not list`)
  }
  if (!decisionHeadings.includes(known.decisionsModelId)) {
    problems.push(`${DOC_FILE} § ${DECISION_SECTION} has no "### ${known.decisionsModelId}" heading`)
  }
  return problems
}

async function scan(globs: string[]): Promise<string[]> {
  const files = new Set<string>()
  for (const pattern of globs) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: REPO_ROOT })) {
      if (file !== REGISTRY_FILE && !SKIPPED.some((skip) => skip.test(file))) files.add(file)
    }
  }
  return [...files].sort()
}

async function main(): Promise<void> {
  const known: KnownModels = {
    registryIds: createModelRegistry().getModelIds(),
    directIds: directModelIds(),
    decisionsModelId: DECISIONS_MODEL_ID,
  }
  const pattern = modelIdPattern(known)
  const read = (file: string) => readFile(resolve(REPO_ROOT, file), "utf-8")

  const uses: ModelIdUse[] = []
  const sources = await scan(SOURCE_GLOBS)
  for (const file of sources) uses.push(...sourceModelIds(file, await read(file), pattern))
  const yamls = await scan(YAML_GLOBS)
  for (const file of yamls) uses.push(...yamlModelIds(file, await read(file), pattern))

  const problems = [...registryProblems(known, await read(DOC_FILE)), ...unknownModelIds(uses, known)]
  if (problems.length > 0) {
    console.error("\n❌ Model ids outside the registry (INV-16):")
    for (const problem of problems) console.error(`   ${problem}`)
    process.exit(1)
  }
  console.log(`✓ ${uses.length} model ids across ${sources.length + yamls.length} files resolve to the registry`)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("check-model-ids failed:", err)
    process.exit(1)
  })
}
