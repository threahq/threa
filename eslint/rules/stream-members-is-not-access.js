import { unwrapTsExpression, walk } from "../lib/ast.js"
import {
  SQL_STATEMENT_VERB,
  cleanSqlText,
  resolveConstInit,
  sqlTableReferences,
  templateText,
  tokenizeSql,
} from "../lib/sql.js"

const STREAM_ACCESS_HELPERS = new Set([
  "streamAccessPredicateSql",
  "rootReadableConditionSql",
  "rootReadableWithoutMembershipSql",
  "roomReadableWithoutMembershipSql",
  "roomReadersAllBrowseSql",
  "docGrantReadableSql",
])
const MAX_CONST_HOPS = 3

function calleeName(callee) {
  const node = unwrapTsExpression(callee)
  if (node?.type === "Identifier") return node.name
  if (node?.type === "MemberExpression" && !node.computed) return node.property.name
  return null
}

function isReference(identifier) {
  const { parent } = identifier
  if (parent?.type === "MemberExpression" && parent.property === identifier && !parent.computed) return false
  return !(parent?.type === "Property" && parent.key === identifier && !parent.computed)
}

function interpolatesAccessHelper(sourceCode, expression, hops) {
  let found = false
  walk(unwrapTsExpression(expression), (node) => {
    if (found) return
    if (node.type === "CallExpression" && STREAM_ACCESS_HELPERS.has(calleeName(node.callee))) found = true
    else if (node.type === "Identifier" && hops < MAX_CONST_HOPS && isReference(node)) {
      const init = resolveConstInit(sourceCode, node)
      if (init) found = interpolatesAccessHelper(sourceCode, init, hops + 1)
    }
  })
  return found
}

function isWriteTarget(tokens, at) {
  const before = tokens[at - 1]?.toUpperCase() === "ONLY" ? at - 2 : at - 1
  const keyword = tokens[before]?.toUpperCase()
  return keyword === "UPDATE" || (keyword === "FROM" && tokens[before - 1]?.toUpperCase() === "DELETE")
}

function readsStreamMembers(text) {
  if (!SQL_STATEMENT_VERB.test(text)) return false
  const tokens = tokenizeSql(text)
  return sqlTableReferences(tokens, "workspace_id").some(
    (reference) =>
      reference.table?.toLowerCase() === "stream_members" && !reference.isInsert && !isWriteTarget(tokens, reference.at)
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "A SQL statement that reads stream_members outside the access owners interpolates a canonical access helper (INV-62)",
    },
    schema: [],
    messages: {
      membershipRead: `This statement reads stream_members but interpolates no access helper. Membership is not access (INV-62): a thread's readers are its root's, and public or guest-public roots are readable without a membership row. Gate on \`streamAccessPredicateSql\` (or the other helpers in features/streams/access.ts), or, when the statement is about participation rather than access (notification levels, rosters, DM peers), write \`// eslint-disable-next-line threa/stream-members-is-not-access -- membership, not access: <why>\`.`,
    },
  },
  create(context) {
    const { sourceCode } = context
    return {
      TemplateLiteral(node) {
        if (!readsStreamMembers(cleanSqlText(templateText(sourceCode, node, 0)))) return
        if (node.expressions.some((expression) => interpolatesAccessHelper(sourceCode, expression, 0))) return
        context.report({ node, messageId: "membershipRead" })
      },
      Literal(node) {
        if (typeof node.value !== "string" || !readsStreamMembers(cleanSqlText(node.value))) return
        context.report({ node, messageId: "membershipRead" })
      },
    }
  },
}
