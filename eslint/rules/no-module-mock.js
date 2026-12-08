import { importedName, staticPropertyName } from "../lib/ast.js"

const VI_MODULE_MOCKS = new Set(["mock", "doMock", "unmock", "doUnmock"])
const JEST_MODULE_MOCKS = new Set(["mock", "doMock", "unmock", "doUnmock", "setMock"])
const GLOBAL_MOCKERS = { vi: VI_MODULE_MOCKS, jest: JEST_MODULE_MOCKS }
const MODULE_MOCKERS = {
  "bun:test": { mock: new Set(["module"]), ...GLOBAL_MOCKERS },
  vitest: { vi: VI_MODULE_MOCKS },
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow replacing a module for every test in the process (INV-48)",
    },
    schema: [],
    messages: {
      moduleMock:
        "Do not replace a module with {{ call }}() (INV-48): the replacement leaks into every test sharing the process. Use a scoped spyOn against a namespace import.",
    },
  },
  create(context) {
    const mockers = new Map(Object.entries(GLOBAL_MOCKERS))
    const namespaces = new Map()

    function bannedMembersOf(node) {
      if (node.type === "Identifier") return mockers.get(node.name)
      if (node.type !== "MemberExpression" || node.object.type !== "Identifier") return undefined
      const bySource = namespaces.get(node.object.name)
      return bySource?.[staticPropertyName(node)]
    }

    return {
      ImportDeclaration(node) {
        const bySource = MODULE_MOCKERS[node.source.value]
        if (!bySource) return
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") namespaces.set(specifier.local.name, bySource)
          if (specifier.type === "ImportSpecifier" && bySource[importedName(specifier)]) {
            mockers.set(specifier.local.name, bySource[importedName(specifier)])
          }
        }
      },
      MemberExpression(node) {
        const name = staticPropertyName(node)
        if (name && bannedMembersOf(node.object)?.has(name)) {
          context.report({ node, messageId: "moduleMock", data: { call: context.sourceCode.getText(node) } })
        }
      },
    }
  },
}
