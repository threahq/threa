import { isIdentifierNamed, staticPropertyName } from "../lib/ast.js"

const REQUEST_NAMES = new Set(["req", "request"])
const INPUT_PARTS = new Set(["body", "query"])
const SCHEMA_PARSE_METHODS = new Set(["parse", "safeParse", "parseAsync", "safeParseAsync"])
const SHARED_VALIDATOR = "validateRequest"

function isRequestInput(node) {
  return (
    node.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    REQUEST_NAMES.has(node.object.name) &&
    INPUT_PARTS.has(staticPropertyName(node))
  )
}

function isEmptyObject(node) {
  return node?.type === "ObjectExpression" && node.properties.length === 0
}

function argumentPosition(node) {
  let current = node
  for (;;) {
    const parent = current.parent
    if (parent?.type === "TSNonNullExpression" || parent?.type === "ParenthesizedExpression") {
      current = parent
      continue
    }
    if (parent?.type === "LogicalExpression" && parent.operator === "??" && parent.left === current) {
      if (!isEmptyObject(parent.right)) return null
      current = parent
      continue
    }
    return parent?.type === "CallExpression" && parent.arguments.includes(current) ? parent : null
  }
}

function isSchemaCall(call) {
  const callee = call.callee
  if (isIdentifierNamed(callee, SHARED_VALIDATOR)) return true
  return (
    callee.type === "MemberExpression" &&
    !isIdentifierNamed(callee.object, "JSON") &&
    SCHEMA_PARSE_METHODS.has(staticPropertyName(callee))
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Request body and query reach handler code only through a Zod schema or the shared validateRequest (INV-55)",
    },
    schema: [],
    messages: {
      rawInput:
        "Read req.{{part}} only as the direct argument of a Zod parse or validateRequest (@threahq/backend-common), never cast, coerced or picked apart first (INV-55).",
      destructured:
        "Destructuring {{part}} off the request skips validation. Pass req.{{part}} to a Zod parse or validateRequest (INV-55).",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (!isRequestInput(node)) return
        const call = argumentPosition(node)
        if (call && isSchemaCall(call)) return
        context.report({ node, messageId: "rawInput", data: { part: staticPropertyName(node) } })
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init?.type !== "Identifier") return
        if (!REQUEST_NAMES.has(node.init.name)) return
        for (const property of node.id.properties) {
          if (property.type !== "Property") continue
          const name = property.computed ? property.key.value : property.key.name
          if (INPUT_PARTS.has(name)) context.report({ node: property, messageId: "destructured", data: { part: name } })
        }
      },
    }
  },
}
