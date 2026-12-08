import { isIdentifierNamed, walk } from "../lib/ast.js"

const SQL_IN_LITERAL =
  /(SELECT\s|INSERT INTO|UPDATE\s+[a-z_]|DELETE FROM|ON CONFLICT|JOIN\s+[a-z_]|WHERE\s+[a-z_]|GROUP BY|ORDER BY|PARTITION BY|UNNEST|unnest\(|ILIKE|RETURNING|FOR UPDATE|CASE WHEN|FROM\s+[a-z_])/
const SQL_KEYWORD =
  /\b(SELECT|INSERT INTO|UPDATE\s|DELETE FROM|ON CONFLICT|JOIN|WHERE|GROUP BY|ORDER BY|PARTITION BY|UNNEST|ILIKE|RETURNING|ROW_NUMBER|FOR UPDATE|CASE WHEN|COALESCE|FROM)\b/
const STATEMENT_NAME = /^(text|sql|query|queries|statement|captured)$/i
const STATEMENT_SUFFIX = /(Sql|Query|Statement)$/
const AMBIGUOUS_NAME = /^(text|captured)$/i
const SQL_MATCHERS = new Set(["toContain", "toMatch", "toStartWith", "toInclude"])
const STATEMENT_ARG_MATCHERS = new Set([...SQL_MATCHERS, "toEqual", "toBe"])

function literalHoldsSql(node, pattern) {
  if (node?.type === "Literal") {
    const raw = typeof node.value === "string" ? node.value : (node.regex?.pattern ?? "")
    return pattern.test(raw)
  }
  if (node?.type === "TemplateLiteral") {
    return node.quasis.some((quasi) => pattern.test(quasi.value.raw))
  }
  return false
}

function subtreeHoldsSql(node) {
  let found = false
  walk(node, (child) => {
    if (!found && literalHoldsSql(child, SQL_KEYWORD)) found = true
  })
  return found
}

function namesAStatement(node) {
  let found = false
  walk(node, (child) => {
    if (found || child.type !== "Identifier") return
    if (STATEMENT_NAME.test(child.name) || STATEMENT_SUFFIX.test(child.name)) found = true
  })
  return found
}

function isStatementNamedIdentifier(node) {
  return node?.type === "Identifier" && (STATEMENT_NAME.test(node.name) || STATEMENT_SUFFIX.test(node.name))
}

function unwrap(node) {
  let current = node
  while (
    current?.type === "ChainExpression" ||
    current?.type === "TSNonNullExpression" ||
    current?.type === "TSAsExpression"
  ) {
    current = current.expression
  }
  return current
}

function isStatementValue(node) {
  const inner = unwrap(node)
  if (!inner) return false
  if (inner.type === "Identifier") return isStatementNamedIdentifier(inner) && !AMBIGUOUS_NAME.test(inner.name)
  if (inner.type !== "MemberExpression" || inner.computed) return false
  if (!isStatementNamedIdentifier(inner.property)) return false
  return !AMBIGUOUS_NAME.test(inner.property.name) || namesAStatement(inner.object)
}

function matcherChain(expectCall) {
  const links = []
  let current = expectCall
  for (;;) {
    const member = current.parent
    if (member?.type !== "MemberExpression" || member.object !== current || member.computed) break
    const name = member.property?.name
    const call = member.parent
    if (call?.type === "CallExpression" && call.callee === member) {
      links.push({ name, args: call.arguments })
      current = call
    } else {
      links.push({ name, args: [] })
      current = member
    }
  }
  return links
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow verifying a repository by asserting on the SQL text it emits (INV-68)",
    },
    schema: [],
    messages: {
      sqlTextAssertion:
        "Asserting on a query's TEXT proves the string was built, not that it runs — not that the columns exist, not that ON CONFLICT matches a real index (INV-68). Verify the statement in a DB-backed integration test: seed rows, run it, assert on what comes back. A fake Querier that ROUTES on query text is fine; the ban is on assertions.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isIdentifierNamed(node.callee, "expect")) return
        const subject = node.arguments[0]
        if (!subject) return

        const links = matcherChain(node)
        if (links.length === 0) return

        const matcherHoldsSql = links.some(
          (link) => SQL_MATCHERS.has(link.name) && link.args.some((arg) => literalHoldsSql(arg, SQL_IN_LITERAL))
        )
        if (matcherHoldsSql) {
          context.report({ node, messageId: "sqlTextAssertion" })
          return
        }

        if (!namesAStatement(subject)) return

        const fragmentsTheStatement =
          isStatementValue(subject) && links.some((link) => SQL_MATCHERS.has(link.name) && link.args.length > 0)
        const matcherNamesStatement = links.some(
          (link) => STATEMENT_ARG_MATCHERS.has(link.name) && link.args.some(isStatementNamedIdentifier)
        )
        const holdsSql = subtreeHoldsSql(subject) || links.some((link) => link.args.some(subtreeHoldsSql))
        if (fragmentsTheStatement || holdsSql || matcherNamesStatement) {
          context.report({ node, messageId: "sqlTextAssertion" })
        }
      },
    }
  },
}
