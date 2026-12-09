import {
  calleeName,
  findVariable,
  isComponentFunction,
  isFunctionNode,
  isHookFunction,
  isIdentifierNamed,
  isUseMemoCallback,
  staticPropertyName,
  unwrapTsExpression,
} from "../lib/ast.js"

const CACHE_READS = new Set(["getQueryData", "getQueriesData"])

function isUseQueryClientCall(node) {
  return node?.type === "CallExpression" && calleeName(node) === "useQueryClient"
}

function isQueryClient(sourceCode, receiver) {
  const target = unwrapTsExpression(receiver)
  if (isUseQueryClientCall(target)) return true
  if (target?.type !== "Identifier") return false
  if (target.name === "queryClient") return true
  const definition = findVariable(sourceCode, target, target.name)?.defs[0]
  return (
    definition?.node.type === "VariableDeclarator" && isUseQueryClientCall(unwrapTsExpression(definition.node.init))
  )
}

function isQueryFn(fn) {
  return fn.parent?.type === "Property" && !fn.parent.computed && isIdentifierNamed(fn.parent.key, "queryFn")
}

function rendersIn(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index]
    if (!isFunctionNode(ancestor)) continue
    if (isQueryFn(ancestor)) return false
    if (isComponentFunction(ancestor) || isHookFunction(ancestor)) return true
    if (!isUseMemoCallback(ancestor)) return false
  }
  return false
}

function propertyValue(object, name) {
  const property = object.properties.find(
    (candidate) => candidate.type === "Property" && !candidate.computed && isIdentifierNamed(candidate.key, name)
  )
  return property ? unwrapTsExpression(property.value) : null
}

function isHandRolledObserver(object) {
  const enabled = propertyValue(object, "enabled")
  return (
    enabled?.type === "Literal" &&
    enabled.value === false &&
    isIdentifierNamed(propertyValue(object, "staleTime"), "Infinity")
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reactive cache reads go through useCacheOnlyQuery; no getQueryData/getQueriesData at render level in a component or hook",
    },
    schema: [],
    messages: {
      renderRead:
        "Do not call {{method}}() at render level for a reactive read: it never re-renders on cache writes. Observe the cache with useCacheOnlyQuery(queryKey, select) from @/hooks/use-cache-only-query.",
      handRolledObserver:
        "A cache-only observer (enabled: false, staleTime: Infinity) goes through useCacheOnlyQuery(queryKey, select) from @/hooks/use-cache-only-query, so the recipe has one owner.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    return {
      CallExpression(node) {
        const callee = unwrapTsExpression(node.callee)
        const method = callee?.type === "MemberExpression" ? staticPropertyName(callee) : null
        if (CACHE_READS.has(method)) {
          if (isQueryClient(sourceCode, callee.object) && rendersIn(sourceCode.getAncestors(node))) {
            context.report({ node, messageId: "renderRead", data: { method } })
          }
          return
        }
        const options = unwrapTsExpression(node.arguments[0])
        if (calleeName(node) === "useQuery" && options?.type === "ObjectExpression" && isHandRolledObserver(options)) {
          context.report({ node, messageId: "handRolledObserver" })
        }
      },
    }
  },
}
