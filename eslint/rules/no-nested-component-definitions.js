import { getNearestComponentFunction, isComponentFunction } from "../lib/ast.js"

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow React component definitions inside other components",
    },
    schema: [],
    messages: {
      nested: "Do not define components inside other components (INV-18). Move this component to module scope.",
    },
  },
  create(context) {
    function check(node) {
      if (!isComponentFunction(node)) {
        return
      }

      const ancestors = context.sourceCode.getAncestors(node)
      const parentComponentFunction = getNearestComponentFunction(ancestors)

      if (parentComponentFunction) {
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
