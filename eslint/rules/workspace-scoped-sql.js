import { workspaceIdExemptTables } from "../allowlists/workspace-scoped-sql.js"
import {
  SQL_CHECKED_ELSEWHERE,
  SQL_CTE_DEFINITION,
  SQL_HIDDEN,
  SQL_SCOPE_BREAKS,
  SQL_STATEMENT_VERB,
  SQL_SUBQUERY_STARTS,
  cleanSqlText,
  sqlPairs,
  sqlScopes,
  sqlTableReferences,
  templateText,
  tokenizeSql,
} from "../lib/sql.js"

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
const SQL_OUTSIDE_OWNER = "outside"
const nameOf = ({ table, alias }) => (alias ?? table).toLowerCase()

function scopeColumnRef(tokens, start, end, column) {
  const index = end - 1
  if (tokens[index]?.toLowerCase() !== column) return -1
  if (end - start === 1) return index
  return end - start === 3 && tokens[start + 1] === "." ? index : -1
}

function sqlComparison(tokens, pairs, from, to) {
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

function splitSqlCondition(tokens, pairs, from, to, word) {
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

function sqlConditionEnd(tokens, pairs, start) {
  for (let index = start; index < tokens.length; index++) {
    const word = tokens[index].toUpperCase()
    const isFunctionCall = (word === "LEFT" || word === "RIGHT") && tokens[index + 1] === "("
    if (pairs.get(index) > index) index = pairs.get(index)
    else if (word === ")" || (SQL_CONDITION_ENDS.has(word) && !isFunctionCall)) return index
  }
  return tokens.length
}

function pinnedTables(tokens, tables, column, crossWorkspace) {
  const { scopes, parents } = sqlScopes(tokens)
  const pairs = sqlPairs(tokens)
  const keyOf = ({ table, alias, at }) => `${scopes[at]}:${(alias ?? table).toLowerCase()}`
  const keyed = tables
    .filter((table) => !table.isInsert)
    .map((table) => ({ ...table, scope: scopes[table.at], key: keyOf(table) }))
  const keys = new Set(keyed.map((table) => table.key))

  const ownerOf = (index) => {
    if (tokens[index - 1] !== ".") {
      const candidates = keyed.filter(
        (table) =>
          table.scope === scopes[index] &&
          !table.alias &&
          !Object.hasOwn(workspaceIdExemptTables, table.table.toLowerCase())
      )
      return candidates.length === 1 ? candidates[0].key : null
    }
    const qualifier = tokens[index - 2].toLowerCase()
    for (let scope = scopes[index]; scope !== undefined; scope = parents.get(scope)) {
      if (keys.has(`${scope}:${qualifier}`)) return `${scope}:${qualifier}`
    }
    return SQL_OUTSIDE_OWNER
  }
  const isValue = ([start, end]) => {
    for (let index = start; index < end; index++) {
      if (tokens[index] === "(" && SQL_SUBQUERY_STARTS.has(tokens[index + 1]?.toUpperCase())) index = pairs.get(index)
      else if (tokens[index].toLowerCase() === column) return false
      else if (tokens[index - 1] === "." && ownerOf(index) !== SQL_OUTSIDE_OWNER) return false
    }
    return true
  }

  const termPins = (from, to) => {
    const isGroup = tokens[from] === "(" && pairs.get(from) === to - 1
    if (isGroup && !SQL_SUBQUERY_STARTS.has(tokens[from + 1]?.toUpperCase())) return conditionPins(from + 1, to - 1)
    const comparison = sqlComparison(tokens, pairs, from, to)
    if (!comparison) return { values: new Set(), edges: [] }
    const { left, right } = comparison
    const leftRef = scopeColumnRef(tokens, ...left, column)
    const rightRef = right ? scopeColumnRef(tokens, ...right, column) : -1
    if (leftRef !== -1 && rightRef !== -1) return { values: new Set(), edges: [[ownerOf(leftRef), ownerOf(rightRef)]] }
    const ref = leftRef === -1 ? rightRef : leftRef
    const other = leftRef === -1 ? left : right
    if (ref === -1 || (other && !isValue(other))) return { values: new Set(), edges: [] }
    return { values: new Set([ownerOf(ref)]), edges: [] }
  }

  const conditionPins = (from, to) => {
    const branches = splitSqlCondition(tokens, pairs, from, to, "OR").map(([start, end]) => {
      const terms = splitSqlCondition(tokens, pairs, start, end, "AND").map(([a, b]) => termPins(a, b))
      return { values: new Set(terms.flatMap((term) => [...term.values])), edges: terms.flatMap((term) => term.edges) }
    })
    if (branches.length === 1) return branches[0]
    const [first, ...rest] = branches
    return {
      values: new Set([...first.values].filter((owner) => rest.every((branch) => branch.values.has(owner)))),
      edges: [],
    }
  }

  const filteredBy = (clause) => {
    const inScope = keyed.filter((table) => table.scope === scopes[clause])
    if (tokens[clause].toUpperCase() !== "ON") return inScope
    let join = clause - 1
    while (join >= 0 && !["JOIN", "USING", "FROM", "(", ";"].includes(tokens[join].toUpperCase())) {
      join = tokens[join] === ")" ? pairs.get(join) - 1 : join - 1
    }
    if (tokens[join]?.toUpperCase() !== "JOIN") return inScope
    const side = tokens[tokens[join - 1]?.toUpperCase() === "OUTER" ? join - 2 : join - 1]?.toUpperCase()
    if (side === "LEFT") return inScope.filter((table) => table.at > join && table.at < clause)
    return side === "RIGHT" || side === "FULL" ? [] : inScope
  }

  const pinned = new Set([SQL_OUTSIDE_OWNER])
  for (const table of keyed) if (crossWorkspace.has(nameOf(table))) pinned.add(table.key)
  const flows = []
  tokens.forEach((token, clause) => {
    const word = token.toUpperCase()
    if (!SQL_CONDITION_STARTS.has(word)) return
    const previous = tokens[clause - 1]?.toUpperCase()
    if (word === "ON" && (previous === "DISTINCT" || tokens[clause + 1]?.toUpperCase() === "CONFLICT")) return
    if (word === "WHERE" && previous === "(" && tokens[clause - 2]?.toUpperCase() === "FILTER") return
    const { values, edges } = conditionPins(clause + 1, sqlConditionEnd(tokens, pairs, clause + 1))
    const filtered = new Set(filteredBy(clause).map((table) => table.key))
    for (const owner of values) if (filtered.has(owner)) pinned.add(owner)
    for (const [left, right] of edges) {
      if (filtered.has(right)) flows.push([left, right])
      if (filtered.has(left)) flows.push([right, left])
    }
  })

  for (let grew = true; grew; ) {
    grew = false
    for (const [from, to] of flows) {
      if (!pinned.has(from) || pinned.has(to)) continue
      pinned.add(to)
      grew = true
    }
  }
  return new Set(tables.filter((table) => !table.isInsert && pinned.has(keyOf(table))))
}

function parseStatement(text, extendsStatement, column) {
  if (!SQL_STATEMENT_VERB.test(text) && !extendsStatement) return null
  const tokens = tokenizeSql(text)
  const cteNames = new Set([...text.matchAll(SQL_CTE_DEFINITION)].map((match) => match[1].toLowerCase()))
  return { tokens, cteNames, references: sqlTableReferences(tokens, column) }
}

function unscopedReferences({ tokens, cteNames, references }, column, marker) {
  const tables = references.filter(
    (item) => item.table && !cteNames.has(item.table.toLowerCase()) && !marker.ctes.has(item.table.toLowerCase())
  )
  const pinned = pinnedTables(tokens, tables, column, marker.aliases)
  const isUnscoped = (item) => {
    if (Object.hasOwn(workspaceIdExemptTables, item.table.toLowerCase())) return false
    if (item.isInsert) return !item.namesScopeColumn && !marker.aliases.has(nameOf(item))
    return !pinned.has(item)
  }
  return references.filter((item) => (item.hidden && !marker.hidden) || (tables.includes(item) && isUnscoped(item)))
}

const MARKER_DIRECTIVE = "threa:cross-workspace"
const MARKER_LINE = /--[ \t]*threa:cross-workspace(?:[ \t]+(.*?))?(?:[ \t]+--[ \t]+(\S.*))?[ \t]*$/
const MARKER_TOKEN = /^(?:cte:)?[a-z_][a-z0-9_]*$/

function readMarker(texts) {
  const marker = { aliases: new Set(), ctes: new Set(), hidden: false, tokens: [], malformed: false }
  for (const line of texts.flatMap((text) => text.split("\n"))) {
    if (!line.includes(MARKER_DIRECTIVE)) continue
    const [, list, reason] = MARKER_LINE.exec(line) ?? []
    const tokens = (list ?? "").split(",").map((token) => token.trim().toLowerCase())
    if (!reason || tokens.some((token) => !MARKER_TOKEN.test(token))) {
      marker.malformed = true
      continue
    }
    for (const token of tokens) {
      marker.tokens.push(token)
      if (token === "hidden") marker.hidden = true
      else if (token.startsWith("cte:")) marker.ctes.add(token.slice(4))
      else marker.aliases.add(token)
    }
  }
  return marker
}

function withoutToken(marker, token) {
  const aliases = new Set(marker.aliases)
  const ctes = new Set(marker.ctes)
  if (token.startsWith("cte:")) ctes.delete(token.slice(4))
  else aliases.delete(token)
  return { ...marker, aliases, ctes, hidden: marker.hidden && token !== "hidden" }
}

function markerProblems(statement, column, marker) {
  if (!statement) return marker.tokens.map((token) => ({ token, messageId: "markerUnknown" }))
  const tableRefs = statement.references.filter((item) => item.table)
  const aliases = new Set(tableRefs.map(nameOf))
  const tableNames = new Set(tableRefs.map((item) => item.table.toLowerCase()))
  const seen = new Set()
  const problems = []
  let kept = marker
  for (const token of marker.tokens) {
    if (seen.has(token)) {
      problems.push({ token, messageId: "markerUnused" })
      continue
    }
    seen.add(token)
    if (token === "hidden") {
      if (!statement.references.some((item) => item.hidden)) problems.push({ token, messageId: "markerUnused" })
      continue
    }
    const isCte = token.startsWith("cte:")
    const name = isCte ? token.slice(4) : token
    if (!(isCte ? tableNames : aliases).has(name)) {
      problems.push({ token, messageId: "markerUnknown" })
      continue
    }
    const without = withoutToken(kept, token)
    const stillFlagged = unscopedReferences(statement, column, without).some(
      (item) => item.table && (isCte ? item.table.toLowerCase() : nameOf(item)) === name
    )
    if (stillFlagged) continue
    problems.push({ token, messageId: "markerUnused" })
    kept = without
  }
  return problems
}

const CONNECT_COPY_RISK =
  "A copy of the row can exist in another workspace under the same id (INV-8): Connect holds read-only copies of a shared stream's rows in a partner workspace."
const MARKER_SYNTAX = "`-- threa:cross-workspace <alias>[, <alias>] -- <reason>`"
const CROSS_WORKSPACE_ESCAPE = `if a table is cross-workspace by design (queue claims, sweepers, lookups by a global secret such as a key hash), name its alias inside the statement's own SQL: ${MARKER_SYNTAX}. Use \`cte:<name>\` for a CTE defined in another fragment and \`hidden\` for a table behind a non-constant \`\${…}\`. Every other table must still be pinned, directly or by equating its scope column to a named alias's.`

function isSqlTaggedTemplate(node) {
  return (
    node.parent.type === "TaggedTemplateExpression" &&
    node.parent.tag.type === "Identifier" &&
    (node.parent.tag.name === "sql" || node.parent.tag.name === "composeSql")
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Require every workspace-scoped table in a SQL statement to be constrained by workspace_id (INV-8)",
    },
    schema: [{ type: "object", properties: { column: { type: "string" } }, additionalProperties: false }],
    messages: {
      unscoped: `Table \`{{target}}\` is not pinned by \`{{column}}\` (compare it to a value, or to the same column of a pinned table). ${CONNECT_COPY_RISK} Constrain \`{{column}}\`, or, ${CROSS_WORKSPACE_ESCAPE}`,
      unscopedInsert: `INSERT INTO \`{{target}}\` does not name \`{{column}}\` in its column list. ${CONNECT_COPY_RISK} Name it in the column list, or, ${CROSS_WORKSPACE_ESCAPE}`,
      hiddenTable: `A table in this statement sits behind a \`\${…}\` that is not a constant in this file, so its scope column cannot be checked. ${CONNECT_COPY_RISK} Write the table name into the statement or a same-file \`const\`, or, ${CROSS_WORKSPACE_ESCAPE}`,
      markerMalformed: `Write the cross-workspace marker as ${MARKER_SYNTAX}: comma-separated aliases, \`cte:<name>\` or \`hidden\`, then \`--\` and the reason the statement crosses workspaces.`,
      markerUnknown:
        "`threa:cross-workspace` names `{{token}}`, but no table in this statement is called that. Name the alias the statement gives the table, in the statement's own SQL rather than in a fragment it embeds.",
      markerUnused:
        "`{{token}}` in `threa:cross-workspace` changes nothing: the statement is already scoped there without it. Remove it, so the marker lists only what crosses workspaces by design.",
    },
  },
  create(context) {
    const column = (context.options[0]?.column ?? "workspace_id").toLowerCase()

    function check(node, ownTexts, text, extendsStatement) {
      const marker = readMarker(ownTexts)
      if (marker.malformed) context.report({ node, messageId: "markerMalformed" })
      const statement = parseStatement(text, extendsStatement, column)
      for (const { token, messageId } of markerProblems(statement, column, marker)) {
        context.report({ node, messageId, data: { token } })
      }
      if (!statement) return
      for (const { table, alias, isInsert, hidden } of unscopedReferences(statement, column, marker)) {
        if (hidden) {
          context.report({ node, messageId: "hiddenTable" })
          continue
        }
        context.report({
          node,
          messageId: isInsert ? "unscopedInsert" : "unscoped",
          data: { target: alias ? `${table} ${alias}` : table, column: `${alias ?? table}.${column}` },
        })
      }
    }

    return {
      TemplateLiteral(node) {
        const text = cleanSqlText(templateText(context.sourceCode, node, 0))
        const opening = text.trimStart()[0]
        const extendsStatement =
          opening === SQL_CHECKED_ELSEWHERE || (opening === SQL_HIDDEN && isSqlTaggedTemplate(node))
        const ownTexts = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
        check(node, ownTexts, text, extendsStatement)
      },
      Literal(node) {
        if (typeof node.value !== "string" || !SQL_STATEMENT_VERB.test(node.value)) return
        check(node, [node.value], cleanSqlText(node.value), false)
      },
    }
  },
}
