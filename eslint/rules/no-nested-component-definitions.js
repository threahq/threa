import { getNearestComponentOrHook, isComponentFunction } from "../lib/ast.js"

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow React component definitions inside other components or hooks (INV-18)",
    },
    schema: [],
    messages: {
      nested:
        "Do not define components inside other components or hooks (INV-18): React sees a new component type every render and remounts it. Move this component to module scope.",
    },
  },
  create(context) {
    function check(node) {
      if (!isComponentFunction(node)) {
        return
      }

      const ancestors = context.sourceCode.getAncestors(node)
      if (getNearestComponentOrHook(ancestors)) {
        context.report({ node, messageId: "nested" })
      }
    }

    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    }
  },
}
