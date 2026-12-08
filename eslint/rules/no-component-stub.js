import { isPascalCaseName, staticPropertyName } from "../lib/ast.js"

function isSpyCallee(callee) {
  if (callee.type === "Identifier") return callee.name === "spyOn"
  return callee.type === "MemberExpression" && staticPropertyName(callee) === "spyOn"
}

function staticString(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

function isDynamicImport(node) {
  const awaited = node?.type === "AwaitExpression" ? node.argument : null
  return awaited?.type === "ImportExpression"
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow stubbing a React component in a frontend test (INV-39)",
    },
    schema: [],
    messages: {
      componentStub:
        "Do not stub the {{ name }} component (INV-39): a stubbed child turns the test into a wiring check that passes while the real child breaks the parent. Mount the real component and stub its data seams (hooks, API modules) instead.",
    },
  },
  create(context) {
    const namespaces = new Set()

    return {
      ImportNamespaceSpecifier(node) {
        namespaces.add(node.local.name)
      },
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && isDynamicImport(node.init)) namespaces.add(node.id.name)
      },
      CallExpression(node) {
        if (!isSpyCallee(node.callee)) return
        const [target, key] = node.arguments
        if (target?.type !== "Identifier" || !namespaces.has(target.name)) return
        const name = staticString(key)
        if (isPascalCaseName(name)) context.report({ node, messageId: "componentStub", data: { name } })
      },
    }
  },
}
