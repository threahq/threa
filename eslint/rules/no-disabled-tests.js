import { importedName, staticPropertyName } from "../lib/ast.js"

const TEST_ROOTS = new Set(["describe", "test", "it", "suite", "bench"])
const DISABLING_MODIFIERS = new Set([
  "skip",
  "todo",
  "only",
  "fixme",
  "skipIf",
  "runIf",
  "if",
  "fail",
  "fails",
  "failing",
])
const DISABLED_CALLEES = new Set(["xit", "xtest", "xdescribe", "fit", "fdescribe"])

function chainRoot(node) {
  let current = node
  while (current) {
    if (current.type === "MemberExpression") current = current.object
    else if (current.type === "CallExpression") current = current.callee
    else if (current.type === "TSNonNullExpression" || current.type === "ChainExpression") current = current.expression
    else return current.type === "Identifier" ? current.name : null
  }
  return null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow skipped, todo, focused, conditional or expected-to-fail tests (INV-26)",
    },
    schema: [],
    messages: {
      disabled:
        "Do not commit a {{ what }} test (INV-26). A test that does not run passes silently; fix it or delete it.",
    },
  },
  create(context) {
    const roots = new Set(TEST_ROOTS)
    const declared = new Set()
    const disabledCallees = []
    return {
      ImportSpecifier(node) {
        if (TEST_ROOTS.has(importedName(node))) roots.add(node.local.name)
      },
      MemberExpression(node) {
        const name = staticPropertyName(node)
        if (name && DISABLING_MODIFIERS.has(name) && roots.has(chainRoot(node.object))) {
          context.report({ node: node.property, messageId: "disabled", data: { what: `.${name}` } })
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === "Identifier") declared.add(node.id.name)
      },
      FunctionDeclaration(node) {
        if (node.id) declared.add(node.id.name)
      },
      Identifier(node) {
        if (!DISABLED_CALLEES.has(node.name)) return
        const { parent } = node
        const isCalled = parent.type === "CallExpression" && parent.callee === node
        const isChained = parent.type === "MemberExpression" && parent.object === node
        if (isCalled || isChained) disabledCallees.push(node)
      },
      "Program:exit"() {
        for (const node of disabledCallees) {
          if (declared.has(node.name)) continue
          context.report({ node, messageId: "disabled", data: { what: `${node.name}()` } })
        }
      },
    }
  },
}
