import { isIdentifierNamed, staticPropertyName } from "../lib/ast.js"

const MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"])
const MIN_RUN = 3

function unwrap(node) {
  let current = node
  while (current?.type === "ChainExpression" || current?.type === "TSNonNullExpression") current = current.expression
  return current
}

function isStaticKey(member) {
  if (!member.computed) return true
  const key = member.property
  return (
    key.type === "Literal" ||
    key.type === "Identifier" ||
    (key.type === "TemplateLiteral" && key.expressions.length === 0)
  )
}

function memberChainRoot(node) {
  let current = unwrap(node)
  if (current?.type !== "MemberExpression") return null
  while (current?.type === "MemberExpression") {
    if (!isStaticKey(current)) return null
    current = unwrap(current.object)
  }
  return current?.type === "Identifier" ? current.name : null
}

function isSimpleValue(node) {
  const value = unwrap(node)
  switch (value?.type) {
    case "Literal":
    case "Identifier":
      return true
    case "TemplateLiteral":
      return value.expressions.length === 0
    case "UnaryExpression":
      return isSimpleValue(value.argument)
    case "MemberExpression":
      return isStaticKey(value) && isSimpleValue(value.object)
    default:
      return false
  }
}

function assertedRoot(statement) {
  if (statement.type !== "ExpressionStatement") return null
  const call = statement.expression.type === "AwaitExpression" ? statement.expression.argument : statement.expression
  if (call.type !== "CallExpression" || call.arguments.length !== 1 || !isSimpleValue(call.arguments[0])) return null
  if (call.callee.type !== "MemberExpression" || !MATCHERS.has(staticPropertyName(call.callee))) return null
  const subject = call.callee.object
  if (subject.type !== "CallExpression" || !isIdentifierNamed(subject.callee, "expect")) return null
  if (subject.arguments.length !== 1) return null
  return memberChainRoot(subject.arguments[0])
}

export default {
  meta: {
    type: "suggestion",
    docs: {
      description: "Assert one object instead of a run of field-by-field assertions on the same root (INV-24)",
    },
    schema: [],
    messages: {
      run: "{{ count }} assertions in a row check fields of `{{ root }}` (INV-24). Assert them as one toMatchObject/toEqual on `{{ root }}` so a failure shows every wrong field, not just the first.",
    },
  },
  create(context) {
    function checkStatements(statements) {
      let runStart = 0
      let runRoot = null
      const flush = (end) => {
        if (runRoot !== null && end - runStart >= MIN_RUN) {
          context.report({
            node: statements[runStart],
            messageId: "run",
            data: { count: String(end - runStart), root: runRoot },
          })
        }
      }
      statements.forEach((statement, index) => {
        const root = assertedRoot(statement)
        if (root !== null && root === runRoot) return
        flush(index)
        runStart = index
        runRoot = root
      })
      flush(statements.length)
    }

    return {
      Program: (node) => checkStatements(node.body),
      BlockStatement: (node) => checkStatements(node.body),
    }
  },
}
