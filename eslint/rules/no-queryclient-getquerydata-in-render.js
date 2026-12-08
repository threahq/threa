import { getNearestComponentFunction, isFunctionNode, isIdentifierNamed } from "../lib/ast.js"

function isQueryClientGetQueryDataCall(node) {
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    isIdentifierNamed(node.property, "getQueryData") &&
    isIdentifierNamed(node.object, "queryClient")
  )
}

function isAllowedGetQueryDataUsage(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index]
    if (!isFunctionNode(ancestor)) {
      continue
    }

    return (
      ancestor.parent?.type === "Property" &&
      !ancestor.parent.computed &&
      isIdentifierNamed(ancestor.parent.key, "queryFn")
    )
  }

  return false
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow queryClient.getQueryData reads directly during component render",
    },
    schema: [],
    messages: {
      renderRead:
        "Do not call queryClient.getQueryData() directly in render for reactive reads. Observe the cache instead: useQuery({ queryKey, queryFn: () => queryClient.getQueryData(queryKey) ?? null, enabled: false, staleTime: Infinity }). enabled: false alone does not re-render on cache writes.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isQueryClientGetQueryDataCall(node.callee)) {
          return
        }

        const ancestors = context.sourceCode.getAncestors(node)
        if (isAllowedGetQueryDataUsage(ancestors)) {
          return
        }

        const nearestComponentFunction = getNearestComponentFunction(ancestors)

        if (nearestComponentFunction) {
          context.report({ node, messageId: "renderRead" })
        }
      },
    }
  },
}
