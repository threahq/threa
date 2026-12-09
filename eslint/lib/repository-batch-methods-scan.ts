import { parse } from "@typescript-eslint/parser"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { format, resolveConfig } from "prettier"
import { REPO_ROOT } from "./oxlint"

const REPOSITORY_SOURCES = ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"]
const REPOSITORY_NAME = /Repository$/
const DECLARES_REPOSITORY = /^export const \w+Repository\b/m
export const BATCH_METHODS_FILE = "eslint/lib/repository-batch-methods.js"

interface Node {
  type: string
  [key: string]: unknown
}

function unwrap(node: Node | null | undefined): Node | null | undefined {
  let current = node
  while (current && ["TSAsExpression", "TSSatisfiesExpression"].includes(current.type)) {
    current = current.expression as Node
  }
  return current
}

function propertyName(property: Node): string | null {
  if (property.type !== "Property" || property.computed) return null
  const key = property.key as Node
  if (key.type === "Identifier") return key.name as string
  if (key.type === "Literal" && typeof key.value === "string") return key.value
  return null
}

function repositoryMethods(source: string): Map<string, Set<string>> {
  const program = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as unknown as { body: Node[] }
  const repositories = new Map<string, Set<string>>()
  for (const statement of program.body) {
    if (statement.type !== "ExportNamedDeclaration") continue
    const declaration = statement.declaration as Node | null
    if (declaration?.type !== "VariableDeclaration") continue
    for (const declarator of declaration.declarations as Node[]) {
      const id = declarator.id as Node
      const init = unwrap(declarator.init as Node | null)
      if (id.type !== "Identifier" || !REPOSITORY_NAME.test(id.name as string) || init?.type !== "ObjectExpression") {
        continue
      }
      const names = (init.properties as Node[]).map(propertyName).filter((name): name is string => name !== null)
      repositories.set(id.name as string, new Set(names))
    }
  }
  return repositories
}

export function batchSibling(method: string, methods: ReadonlySet<string>): string | null {
  const candidates = [`${method}Many`, `${method}Batch`, `${method}s`, method.replace(/Id(?=[A-Z]|$)/, "Ids")]
  return candidates.find((candidate) => candidate !== method && methods.has(candidate)) ?? null
}

function siblingPairs(methods: ReadonlySet<string>): Record<string, string> {
  const pairs: Record<string, string> = {}
  for (const method of [...methods].sort()) {
    const sibling = batchSibling(method, methods)
    if (sibling) pairs[method] = sibling
  }
  return pairs
}

export function scanRepositoryBatchMethods(): Record<string, Record<string, string>> {
  const declarations = new Map<string, Array<Record<string, string>>>()
  for (const pattern of REPOSITORY_SOURCES) {
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: REPO_ROOT })) {
      if (file.includes("/node_modules/") || file.endsWith(".test.ts")) continue
      const source = readFileSync(path.join(REPO_ROOT, file), "utf8")
      if (!DECLARES_REPOSITORY.test(source)) continue
      for (const [name, methods] of repositoryMethods(source)) {
        const list = declarations.get(name) ?? []
        list.push(siblingPairs(methods))
        declarations.set(name, list)
      }
    }
  }
  const map: Record<string, Record<string, string>> = {}
  for (const name of [...declarations.keys()].sort()) {
    const [first, ...rest] = declarations.get(name)!
    const shared = Object.entries(first).filter(([method, sibling]) => rest.every((pairs) => pairs[method] === sibling))
    if (shared.length > 0) map[name] = Object.fromEntries(shared)
  }
  return map
}

if (import.meta.main) {
  const target = path.join(REPO_ROOT, BATCH_METHODS_FILE)
  const source = `export const repositoryBatchMethods = ${JSON.stringify(scanRepositoryBatchMethods())}\n`
  writeFileSync(target, await format(source, { ...(await resolveConfig(target)), filepath: target }))
}
