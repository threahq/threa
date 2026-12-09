#!/usr/bin/env bun
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import ts from "typescript"

const REPO_ROOT = resolve(import.meta.dir, "..")
const SOURCE_ROOT = "packages/types/src"
const SCAN_GLOBS = ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"]
const SKIPPED = [/\.(test|spec)\.tsx?$/, /(^|\/)__tests__\//, /(^|\/)test\//, /\.d\.ts$/]
const MIN_MEMBERS = 3
const ALLOW_MARKER = /\/\/\s*INV-31-allow:\s*\S/

export const EXEMPT_PREFIXES: Record<string, string> = {
  "packages/cli/": "the CLI mirrors @threahq/types on purpose; packages/cli/src/tools/constants.test.ts owns the drift",
}

export interface SourceSet {
  name: string
  file: string
  key: string
}

export interface LiteralSet {
  file: string
  line: number
  kind: "union" | "z.enum" | "as const"
  key: string
}

function setKey(members: string[]): string | null {
  const unique = [...new Set(members)].sort()
  return unique.length >= MIN_MEMBERS ? JSON.stringify(unique) : null
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isParenthesizedExpression(current) || ts.isSatisfiesExpression(current)) current = current.expression
  return current
}

function stringText(node: ts.Node): string | null {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : null
}

function arrayLiteralMembers(node: ts.Expression): string[] | null {
  const array = unwrap(node)
  if (!ts.isArrayLiteralExpression(array)) return null
  const members = array.elements.map(stringText)
  return members.every((member) => member !== null) ? (members as string[]) : null
}

function objectLiteralValues(node: ts.Expression): string[] | null {
  const object = unwrap(node)
  if (!ts.isObjectLiteralExpression(object)) return null
  const values = object.properties.map((property) =>
    ts.isPropertyAssignment(property) ? stringText(unwrap(property.initializer)) : null
  )
  return values.every((value) => value !== null) ? (values as string[]) : null
}

const NULLISH_TYPES = new Set([ts.SyntaxKind.NullKeyword, ts.SyntaxKind.UndefinedKeyword])

function isNullish(node: ts.TypeNode): boolean {
  return NULLISH_TYPES.has(node.kind) || (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword)
}

function unionMembers(node: ts.TypeNode): string[] | null {
  if (ts.isParenthesizedTypeNode(node)) return unionMembers(node.type)
  if (!ts.isUnionTypeNode(node)) return null
  const members = node.types
    .filter((member) => !isNullish(member))
    .map((member) => (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal) ? member.literal.text : null))
  return members.every((member) => member !== null) ? (members as string[]) : null
}

function asConstOperand(node: ts.Node): ts.Expression | null {
  if (!ts.isAsExpression(node)) return null
  if (!ts.isTypeReferenceNode(node.type) || node.type.typeName.getText() !== "const") return null
  return node.expression
}

function zodEnumMembers(node: ts.Node): string[] | null {
  if (!ts.isCallExpression(node) || node.arguments.length === 0) return null
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "enum") return null
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== "z") return null
  return arrayLiteralMembers(node.arguments[0]!)
}

function isExported(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
}

export function sourceSets(file: string, text: string): SourceSet[] {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const sets: SourceSet[] = []
  const add = (name: string, members: string[] | null) => {
    const key = members && setKey(members)
    if (key) sets.push({ name, file, key })
  }
  for (const statement of sourceFile.statements) {
    if (!isExported(statement)) continue
    if (ts.isTypeAliasDeclaration(statement)) add(statement.name.text, unionMembers(statement.type))
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue
      const name = declaration.name.text
      const operand = asConstOperand(unwrap(declaration.initializer))
      if (operand) add(name, arrayLiteralMembers(operand) ?? objectLiteralValues(operand))
      add(name, zodEnumMembers(unwrap(declaration.initializer)))
    }
  }
  return sets
}

const MAY_HOLD_A_SET = /as const|\.enum\(|["'`]\s*\|/

export function literalSets(file: string, text: string): LiteralSet[] {
  if (!MAY_HOLD_A_SET.test(text)) return []
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind)
  const lines = text.split("\n")
  const found: LiteralSet[] = []
  const add = (node: ts.Node, kind: LiteralSet["kind"], members: string[] | null) => {
    const key = members && setKey(members)
    if (!key) return
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    if (ALLOW_MARKER.test(lines[line] ?? "") || ALLOW_MARKER.test(lines[line - 1] ?? "")) return
    found.push({ file, line: line + 1, kind, key })
  }
  const visit = (node: ts.Node) => {
    if (ts.isUnionTypeNode(node) && !ts.isUnionTypeNode(node.parent)) add(node, "union", unionMembers(node))
    add(node, "z.enum", zodEnumMembers(node))
    const operand = asConstOperand(node)
    if (operand) add(node, "as const", arrayLiteralMembers(operand))
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

export function duplicateProblems(sources: SourceSet[], uses: LiteralSet[]): string[] {
  const byKey = new Map<string, SourceSet[]>()
  for (const source of sources) byKey.set(source.key, [...(byKey.get(source.key) ?? []), source])
  const exempt = (file: string) => Object.keys(EXEMPT_PREFIXES).some((prefix) => file.startsWith(prefix))
  return uses.flatMap((use) => {
    const owners = byKey.get(use.key)
    if (!owners || exempt(use.file)) return []
    const names = owners.map((owner) => `${owner.name} (${owner.file})`).join(" or ")
    return [`${use.file}:${use.line} redeclares ${use.kind} ${use.key}, which @threahq/types exports as ${names}`]
  })
}

async function scan(globs: string[], keep: (file: string) => boolean): Promise<string[]> {
  const files = new Set<string>()
  for (const pattern of globs) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: REPO_ROOT })) {
      if (keep(file) && !SKIPPED.some((skip) => skip.test(file))) files.add(file)
    }
  }
  return [...files].sort()
}

async function main(): Promise<void> {
  const read = (file: string) => readFile(resolve(REPO_ROOT, file), "utf-8")
  const sources: SourceSet[] = []
  for (const file of await scan([`${SOURCE_ROOT}/**/*.ts`], () => true))
    sources.push(...sourceSets(file, await read(file)))

  const uses: LiteralSet[] = []
  const targets = await scan(SCAN_GLOBS, (file) => !file.startsWith(`${SOURCE_ROOT}/`))
  for (const file of targets) uses.push(...literalSets(file, await read(file)))

  const problems = duplicateProblems(sources, uses)
  if (problems.length > 0) {
    console.error(
      "\n❌ String-literal sets copied from @threahq/types (INV-31, INV-33). Import the constant or derive the type:"
    )
    for (const problem of problems) console.error(`   ${problem}`)
    process.exit(1)
  }
  console.log(
    `✓ ${uses.length} literal sets across ${targets.length} files; none copies one of ${sources.length} @threahq/types sets`
  )
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("check-literal-sets failed:", err)
    process.exit(1)
  })
}
