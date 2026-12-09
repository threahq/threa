import { unwrapTsExpression } from "../lib/ast.js"
import {
  SQL_SUBQUERY_STARTS,
  cleanSqlText,
  isSqlConditionStart,
  resolveConstInit,
  splitSqlCondition,
  sqlComparison,
  sqlConditionEnd,
  sqlPairs,
  tokenizeSql,
} from "../lib/sql.js"

const BIND = /^__sqlbind(\d+)__$/
const TIMESTAMP_COLUMN = /_at$/i
const ROW_KEYWORDS = new Set(["AND", "OR", "NOT", "WHERE", "ON", "HAVING", "WHEN", "ROW"])
const MAX_CONST_HOPS = 3

function render(template) {
  const bound = []
  const text = template.quasis
    .map((quasi, index) => {
      if (index === 0) return quasi.value.cooked ?? quasi.value.raw
      bound.push(template.expressions[index - 1])
      return ` __sqlbind${index - 1}__ ${quasi.value.cooked ?? quasi.value.raw}`
    })
    .join("")
  return { tokens: tokenizeSql(cleanSqlText(text)), bound }
}

function isColumnRef(tokens, [start, end], name) {
  const last = tokens[end - 1]
  if (!last || !/^[A-Za-z_]/.test(last) || BIND.test(last)) return false
  if (name && !name.test(last)) return false
  return end - start === 1 || (end - start === 3 && tokens[start + 1] === ".")
}

function withoutCast(tokens, [start, end]) {
  return end - start > 3 && tokens[end - 3] === ":" && tokens[end - 2] === ":" ? [start, end - 3] : [start, end]
}

function isPlaceholder(tokens, range) {
  const [start, end] = withoutCast(tokens, range)
  if (end - start === 1) return BIND.test(tokens[start])
  return end - start >= 2 && tokens[start] === "$" && tokens.slice(start + 1, end).every((token) => /^\d$/.test(token))
}

function isExcluded(tokens, [start, end]) {
  return end - start === 3 && tokens[start].toUpperCase() === "EXCLUDED" && tokens[start + 1] === "."
}

function comparesTimestampForEquality(tokens, pairs, from, to) {
  const isGroup = tokens[from] === "(" && pairs.get(from) === to - 1
  if (isGroup && !SQL_SUBQUERY_STARTS.has(tokens[from + 1]?.toUpperCase())) {
    return conditionComparesTimestamp(tokens, pairs, from + 1, to - 1)
  }
  const comparison = sqlComparison(tokens, pairs, from, to)
  if (!comparison?.right) return false
  const { left, right } = comparison
  const isOperand = (range) =>
    isPlaceholder(tokens, range) || isExcluded(tokens, range) || isColumnRef(tokens, range, TIMESTAMP_COLUMN)
  return (
    (isColumnRef(tokens, left, TIMESTAMP_COLUMN) && isOperand(right)) ||
    (isColumnRef(tokens, right, TIMESTAMP_COLUMN) && isOperand(left))
  )
}

function conditionComparesTimestamp(tokens, pairs, from, to) {
  return splitSqlCondition(tokens, pairs, from, to, "OR").some(([start, end]) =>
    splitSqlCondition(tokens, pairs, start, end, "AND").some(([a, b]) =>
      comparesTimestampForEquality(tokens, pairs, a, b)
    )
  )
}

function timestampEqualities(tokens, pairs) {
  const found = []
  tokens.forEach((_, clause) => {
    if (!isSqlConditionStart(tokens, clause)) return
    if (conditionComparesTimestamp(tokens, pairs, clause + 1, sqlConditionEnd(tokens, pairs, clause + 1))) {
      found.push(clause)
    }
  })
  return found
}

function firstElement(tokens, pairs, open) {
  const close = pairs.get(open)
  for (let index = open + 1; index < close; index++) {
    if (pairs.get(index) > index) index = pairs.get(index)
    else if (tokens[index] === ",") return [open + 1, index]
  }
  return null
}

function operatorEnd(tokens, index) {
  if (BIND.test(tokens[index] ?? "")) return index + 1
  if (tokens[index] !== "<" && tokens[index] !== ">") return -1
  return tokens[index + 1] === "=" ? index + 2 : index + 1
}

function isExactBound(sourceCode, expression, hops = 0) {
  let node = unwrapTsExpression(expression)
  if (node?.type === "ChainExpression") node = node.expression
  if (!node) return false
  if (node.type === "MemberExpression") return !node.computed && node.property.name === "at"
  if (node.type === "Identifier") {
    if (node.name === "KEYSET_EPOCH") return true
    return hops < MAX_CONST_HOPS && isExactBound(sourceCode, resolveConstInit(sourceCode, node), hops + 1)
  }
  if (node.type === "LogicalExpression") {
    return isExactBound(sourceCode, node.left, hops) && isExactBound(sourceCode, node.right, hops)
  }
  if (node.type === "ConditionalExpression") {
    return isExactBound(sourceCode, node.consequent, hops) && isExactBound(sourceCode, node.alternate, hops)
  }
  return false
}

function inexactKeysetBounds(sourceCode, tokens, pairs, bound) {
  const found = []
  tokens.forEach((token, open) => {
    if (token !== "(") return
    const previous = tokens[open - 1]
    if (previous && /^[A-Za-z_]/.test(previous) && !ROW_KEYWORDS.has(previous.toUpperCase())) return
    const column = firstElement(tokens, pairs, open)
    if (!column || !isColumnRef(tokens, column, TIMESTAMP_COLUMN)) return
    let boundOpen = operatorEnd(tokens, pairs.get(open) + 1)
    if (tokens[boundOpen]?.toUpperCase() === "ROW") boundOpen++
    if (boundOpen === -1 || tokens[boundOpen] !== "(") return
    const first = tokens[boundOpen + 1]
    if (SQL_SUBQUERY_STARTS.has(first?.toUpperCase())) return
    const bind = BIND.exec(first ?? "")
    const isPositional = first === "$" && /^\d+$/.test(tokens[boundOpen + 2] ?? "")
    if (isPositional || (bind && !isExactBound(sourceCode, bound[Number(bind[1])]))) found.push(open)
  })
  return found
}

const INV_66 =
  "timestamptz keeps microseconds and a JS Date only milliseconds, so a value that went through JS never equals the stored one exactly (INV-66)."

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "No equality on a *_at column in a SQL condition, and keyset bounds on a *_at column come from a KeysetCursor (INV-66)",
    },
    schema: [],
    messages: {
      equality: `This condition compares a timestamp column for equality. ${INV_66} Compare-and-swap on an INTEGER version column (scheduled_messages.version, link_previews.refresh_version), or on the row's id.`,
      keyset: `This keyset bound on a timestamp column is a JS value, not a KeysetCursor. ${INV_66} A Date boundary lands below the real one: DESC pages skip the rows sharing its millisecond, ASC pages repeat them. Bind \`cursor.at\` (KeysetCursor, apps/backend/src/lib/keyset-cursor.ts) or KEYSET_EPOCH with \`::timestamptz\`, or compare against a \`(SELECT …)\` of the cursor row.`,
    },
  },
  create(context) {
    function check(node, tokens, bound) {
      const pairs = sqlPairs(tokens)
      const report = (messageId) => () => context.report({ node, messageId })
      timestampEqualities(tokens, pairs).forEach(report("equality"))
      inexactKeysetBounds(context.sourceCode, tokens, pairs, bound).forEach(report("keyset"))
    }

    return {
      TemplateLiteral(node) {
        const { tokens, bound } = render(node)
        check(node, tokens, bound)
      },
      Literal(node) {
        if (typeof node.value !== "string" || !/_at\b/i.test(node.value)) return
        check(node, tokenizeSql(cleanSqlText(node.value)), [])
      },
    }
  },
}
