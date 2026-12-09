import { unwrapTsExpression } from "./ast.js"

export const SQL_STATEMENT_VERB = /\b(?:SELECT|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\b|\bUPDATE\s[^;]*?\bSET\b/
export const SQL_HIDDEN = "\u0000"
export const SQL_CHECKED_ELSEWHERE = "\u0001"
export const ADVISORY_XACT_LOCK = /\bpg_(?:try_)?advisory_xact_lock\b/i
const SQL_MAX_CONST_HOPS = 3
const SQL_TABLE_KEYWORDS = new Set(["FROM", "JOIN", "UPDATE", "INTO", "USING"])
const SQL_KEYWORDS_AFTER_TABLE = new Set([
  "WHERE",
  "ON",
  "USING",
  "SET",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "FULL",
  "CROSS",
  "NATURAL",
  "ORDER",
  "GROUP",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "FOR",
  "FROM",
  "RETURNING",
  "WINDOW",
  "FETCH",
  "TABLESAMPLE",
  "VALUES",
  "SELECT",
  "DEFAULT",
  "OVERRIDING",
  "WITH",
])
export const SQL_SUBQUERY_STARTS = new Set(["SELECT", "WITH", "VALUES", "INSERT", "UPDATE", "DELETE"])
export const SQL_SCOPE_BREAKS = new Set(["UNION", "INTERSECT", "EXCEPT", ";"])
const SQL_FROM_TAKES_A_COLUMN_IN = new Set(["EXTRACT", "TRIM", "SUBSTRING", "OVERLAY"])
const SQL_FROM_LIST_ENDS = new Set([
  ...SQL_SCOPE_BREAKS,
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "WINDOW",
  "FETCH",
  "FOR",
  "RETURNING",
  "SET",
  "WHEN",
  "DO",
  "SELECT",
  "VALUES",
])
export const SQL_CTE_DEFINITION =
  /(?:\bWITH(?:\s+RECURSIVE)?|,)\s+(\w+)\s*(?:\([^)]*\))?\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi

function isSqlRawCall(node) {
  return (
    node.type === "CallExpression" &&
    node.arguments.length === 1 &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "sql" &&
    node.callee.property.name === "raw"
  )
}

export function resolveConstInit(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)
    if (!variable) continue
    const [definition] = variable.defs
    const isConst = variable.defs.length === 1 && definition.type === "Variable" && definition.parent.kind === "const"
    return isConst ? definition.node.init : null
  }
  return null
}

const TRANSACTION_CONTROL = /^\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE)\b/i

function leadingText(sourceCode, expression, hops = 0) {
  const node = unwrapTsExpression(expression)
  if (!node) return null
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null
  if (node.type === "TemplateLiteral") return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  if (node.type === "TaggedTemplateExpression") return leadingText(sourceCode, node.quasi, hops)
  if (node.type === "ObjectExpression") {
    const text = node.properties.find(
      (property) => property.type === "Property" && !property.computed && property.key.name === "text"
    )
    return text ? leadingText(sourceCode, text.value, hops) : null
  }
  if (node.type === "Identifier" && hops < 2)
    return leadingText(sourceCode, resolveConstInit(sourceCode, node), hops + 1)
  return null
}

export function transactionControlStatement(sourceCode, statement) {
  return leadingText(sourceCode, statement)?.match(TRANSACTION_CONTROL)?.[0].trim().toUpperCase() ?? null
}

function fragmentText(sourceCode, expression, hops) {
  const node = unwrapTsExpression(expression)
  if (!node) return SQL_HIDDEN
  if (isSqlRawCall(node)) return fragmentText(sourceCode, node.arguments[0], hops)
  if (node.type === "Identifier") {
    return hops < SQL_MAX_CONST_HOPS
      ? fragmentText(sourceCode, resolveConstInit(sourceCode, node), hops + 1)
      : SQL_HIDDEN
  }
  const isSqlTag = node.type === "TaggedTemplateExpression" && node.tag.type === "Identifier" && node.tag.name === "sql"
  const template = isSqlTag ? node.quasi : node
  if (template.type === "TemplateLiteral") {
    const text = templateText(sourceCode, template, hops)
    return SQL_STATEMENT_VERB.test(text) ? SQL_CHECKED_ELSEWHERE : text
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return SQL_STATEMENT_VERB.test(node.value) ? SQL_CHECKED_ELSEWHERE : node.value
  }
  return SQL_HIDDEN
}

export function templateText(sourceCode, template, hops) {
  return template.quasis
    .map((quasi, index) => {
      const fragment = index === 0 ? "" : fragmentText(sourceCode, template.expressions[index - 1], hops)
      return fragment + (quasi.value.cooked ?? quasi.value.raw)
    })
    .join("")
}

export function cleanSqlText(text) {
  return text
    .replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith("'") ? "''" : " "))
    .replace(/"/g, " ")
}

export function tokenizeSql(text) {
  return text.match(/[A-Za-z_][A-Za-z0-9_]*|\S/g) ?? []
}

function isFreeSqlWord(token) {
  return token !== undefined && /^[A-Za-z_]/.test(token) && !SQL_KEYWORDS_AFTER_TABLE.has(token.toUpperCase())
}

function matchingParen(tokens, openIndex) {
  let depth = 0
  for (let index = openIndex; index < tokens.length; index++) {
    if (tokens[index] === "(") depth++
    else if (tokens[index] === ")" && --depth === 0) return index
  }
  return tokens.length - 1
}

export function sqlScopes(tokens) {
  const stack = [{ scope: -1, opensScope: true }]
  const parents = new Map()
  const scopes = tokens.map((token, index) => {
    if (token === ")" && stack.length > 1) stack.pop()
    const top = stack.at(-1)
    const { scope } = top
    if (token === "(") {
      const opensSubquery = SQL_SUBQUERY_STARTS.has(tokens[index + 1]?.toUpperCase())
      if (opensSubquery) parents.set(index, scope)
      stack.push({ scope: opensSubquery ? index : scope, opensScope: opensSubquery })
    } else if (SQL_SCOPE_BREAKS.has(token.toUpperCase())) {
      parents.set(index, top.opensScope ? parents.get(scope) : scope)
      stack[stack.length - 1] = { scope: index, opensScope: true }
    }
    return scope
  })
  return { scopes, parents }
}

export function sqlPairs(tokens) {
  const pairs = new Map()
  const closers = { ")": "(", "]": "[", END: "CASE" }
  const open = { "(": [], "[": [], CASE: [] }
  tokens.forEach((token, index) => {
    const word = token.toUpperCase()
    if (word in open) open[word].push(index)
    const opener = word in closers ? open[closers[word]].pop() : undefined
    if (opener !== undefined) pairs.set(opener, index).set(index, opener)
  })
  return pairs
}

function readQualifiedName(tokens, start) {
  let index = start
  let name = tokens[index++]
  let schema = null
  while (tokens[index] === "." && isFreeSqlWord(tokens[index + 1])) {
    schema ??= name
    name = tokens[index + 1]
    index += 2
  }
  return { name, schema, next: index }
}

function readAlias(tokens, start) {
  let index = start
  if (tokens[index]?.toUpperCase() === "AS") index++
  const alias = isFreeSqlWord(tokens[index]) ? tokens[index++] : null
  return { alias, next: index }
}

function skipColumnAliases(tokens, index) {
  return tokens[index] === "(" ? matchingParen(tokens, index) + 1 : index
}

function readFromItem(tokens, start) {
  let index = start
  while (["LATERAL", "ONLY"].includes(tokens[index]?.toUpperCase())) index++

  if (tokens[index] === "(") {
    const { alias, next } = readAlias(tokens, matchingParen(tokens, index) + 1)
    const afterParen = alias ? skipColumnAliases(tokens, next) : next
    if (SQL_SUBQUERY_STARTS.has(tokens[index + 1]?.toUpperCase())) return { table: null, next: afterParen }
    return { ...readFromItem(tokens, index + 1), next: afterParen }
  }
  if (tokens[index] === SQL_HIDDEN) {
    return { hidden: true, next: skipColumnAliases(tokens, readAlias(tokens, index + 1).next) }
  }
  if (!isFreeSqlWord(tokens[index])) return { table: null, next: index + 1 }

  const { name, schema, next } = readQualifiedName(tokens, index)
  const isFunction = tokens[next] === "("
  const { alias, next: afterAlias } = readAlias(tokens, isFunction ? matchingParen(tokens, next) + 1 : next)
  return {
    table: isFunction || /^(?:pg_|information_schema)/i.test(schema ?? name) ? null : name,
    alias,
    at: index,
    next: skipColumnAliases(tokens, afterAlias),
  }
}

function readInsertTarget(tokens, start, column) {
  if (tokens[start] === SQL_HIDDEN) return { hidden: true }
  if (!isFreeSqlWord(tokens[start])) return { table: null }
  const { name, next } = readQualifiedName(tokens, start)
  const { alias, next: afterAlias } = readAlias(tokens, next)
  const namesScopeColumn =
    tokens[afterAlias] === "(" &&
    tokens.slice(afterAlias + 1, matchingParen(tokens, afterAlias)).some((token) => token.toLowerCase() === column)
  return { table: name, alias, at: start, isInsert: true, namesScopeColumn }
}

export function sqlTableReferences(tokens, column) {
  const references = []
  const levels = [{ opener: undefined, inFromList: false }]
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    const previous = tokens[index - 1]?.toUpperCase()
    if (token === "(" || token === "[") {
      levels.push({ opener: previous, inFromList: false })
      continue
    }
    if (token === ")" || token === "]") {
      if (levels.length > 1) levels.pop()
      continue
    }

    const level = levels.at(-1)
    const keyword = token.toUpperCase()
    if (token === ",") {
      if (level.inFromList) references.push(readFromItem(tokens, index + 1))
      continue
    }
    if (SQL_FROM_LIST_ENDS.has(keyword)) level.inFromList = false
    if (!SQL_TABLE_KEYWORDS.has(keyword)) continue
    if (keyword === "FROM" && (previous === "DISTINCT" || SQL_FROM_TAKES_A_COLUMN_IN.has(level.opener))) continue
    if (keyword === "UPDATE" && ["FOR", "KEY", "DO"].includes(previous)) continue
    if (keyword === "USING" && tokens[index + 1] === "(") continue

    if (keyword === "INTO" && previous === "INSERT") {
      references.push(readInsertTarget(tokens, index + 1, column))
      continue
    }
    if (keyword === "FROM" || keyword === "USING") level.inFromList = true
    references.push(readFromItem(tokens, index + 1))
  }
  return references
}

const SQL_CONDITION_STARTS = new Set(["WHERE", "ON", "HAVING"])
const SQL_CONDITION_ENDS = new Set([
  ...SQL_SCOPE_BREAKS,
  ...SQL_CONDITION_STARTS,
  "GROUP",
  "ORDER",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "FOR",
  "WINDOW",
  "RETURNING",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "FULL",
  "CROSS",
  "NATURAL",
  "DO",
  "SET",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  ",",
])

export function isSqlConditionStart(tokens, index) {
  const word = tokens[index].toUpperCase()
  if (!SQL_CONDITION_STARTS.has(word)) return false
  const previous = tokens[index - 1]?.toUpperCase()
  return !(word === "ON" && (previous === "DISTINCT" || tokens[index + 1]?.toUpperCase() === "CONFLICT"))
}

export function sqlComparison(tokens, pairs, from, to) {
  for (let index = from; index < to; index++) {
    if (pairs.get(index) > index) {
      index = pairs.get(index)
      continue
    }
    const word = tokens[index].toUpperCase()
    if (word === "=" && !["<", ">", "!"].includes(tokens[index - 1])) {
      return { left: [from, index], right: [index + 1, to] }
    }
    if (word === "IN" && tokens[index - 1]?.toUpperCase() !== "NOT") return { left: [from, index], right: null }
    if (word === "IS") {
      const rest = tokens.slice(index + 1, to).map((token) => token.toUpperCase())
      if (rest.join(" ") === "NULL") return { left: [from, index], right: null }
      if (rest.slice(0, 3).join(" ") === "NOT DISTINCT FROM") return { left: [from, index], right: [index + 4, to] }
      return null
    }
  }
  return null
}

export function splitSqlCondition(tokens, pairs, from, to, word) {
  const parts = []
  let start = from
  for (let index = from; index < to; index++) {
    if (pairs.get(index) > index) index = pairs.get(index)
    else if (tokens[index].toUpperCase() === word) {
      parts.push([start, index])
      start = index + 1
    }
  }
  parts.push([start, to])
  return parts
}

export function sqlConditionEnd(tokens, pairs, start) {
  for (let index = start; index < tokens.length; index++) {
    const word = tokens[index].toUpperCase()
    const isFunctionCall = (word === "LEFT" || word === "RIGHT") && tokens[index + 1] === "("
    if (pairs.get(index) > index) index = pairs.get(index)
    else if (word === ")" || (SQL_CONDITION_ENDS.has(word) && !isFunctionCall)) return index
  }
  return tokens.length
}
