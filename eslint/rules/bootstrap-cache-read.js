import { calleeName, findVariable, staticPropertyName, unwrapTsExpression, walk } from "../lib/ast.js"

const BOOTSTRAP_TYPES = new Set(["WorkspaceBootstrap", "StreamBootstrap", "CachedStreamBootstrap"])
const KEY_FACTORIES = new Set(["workspaceKeys", "streamKeys"])
const KEY_ROOTS = new Set(["workspaces", "streams"])
const CLIENT_READS = new Set(["getQueryData", "getQueriesData", "ensureQueryData", "fetchQuery"])
const HOOK_READS = new Set(["useQuery", "useSuspenseQuery", "useCacheOnlyQuery"])
const FALLBACKS = new Set(["workspaceHydrationFallback", "streamHydrationFallback"])
const CACHE_WRITES = new Set(["setQueryData", "setQueriesData"])

function bootstrapTypeName(typeNode) {
  let found = null
  walk(typeNode, (node) => {
    if (found || node.type !== "TSTypeReference" || node.typeName.type !== "Identifier") return
    if (BOOTSTRAP_TYPES.has(node.typeName.name)) found = node.typeName.name
  })
  return found
}

function isKeyFactoryCall(node) {
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false
  const { object } = node.callee
  return (
    object.type === "Identifier" && KEY_FACTORIES.has(object.name) && staticPropertyName(node.callee) === "bootstrap"
  )
}

function isLiteralBootstrapKey(node) {
  if (node?.type !== "ArrayExpression") return false
  const [root, segment] = node.elements
  return (
    root?.type === "Literal" &&
    KEY_ROOTS.has(root.value) &&
    segment?.type === "Literal" &&
    segment.value === "bootstrap"
  )
}

function isBootstrapKey(sourceCode, expression, seen = new Set()) {
  const node = unwrapTsExpression(expression)
  if (!node) return false
  if (isKeyFactoryCall(node) || isLiteralBootstrapKey(node)) return true
  if (node.type === "ConditionalExpression") {
    return isBootstrapKey(sourceCode, node.consequent, seen) || isBootstrapKey(sourceCode, node.alternate, seen)
  }
  if (node.type === "LogicalExpression") {
    return isBootstrapKey(sourceCode, node.left, seen) || isBootstrapKey(sourceCode, node.right, seen)
  }
  if (node.type !== "Identifier" || seen.has(node.name)) return false
  seen.add(node.name)
  const definition = findVariable(sourceCode, node, node.name)?.defs[0]
  return definition?.node.type === "VariableDeclarator" && isBootstrapKey(sourceCode, definition.node.init, seen)
}

function insideCacheWrite(node) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === "CallExpression" && parent.arguments.includes(child) && CACHE_WRITES.has(calleeName(parent)))
      return true
  }
  return false
}

function readsStateData(call) {
  const { parent } = call
  return parent?.type === "MemberExpression" && parent.object === call && staticPropertyName(parent) === "data"
}

function queryKeyOf(argument) {
  const node = unwrapTsExpression(argument)
  if (node?.type !== "ObjectExpression") return node
  const property = node.properties.find(
    (candidate) => candidate.type === "Property" && !candidate.computed && candidate.key.name === "queryKey"
  )
  return property?.value
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "The bootstrap query cache is read only through its typed owners, which hide IDB-stored fields (INV-72).",
    },
    schema: [
      {
        type: "object",
        properties: { countFallbacks: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
    messages: {
      rawRead:
        "INV-72: '{{name}}' reads the bootstrap query cache directly, which bypasses the type that hides IDB-stored fields. Read stored fields from their IDB store hook; read the rest through useCachedWorkspaceBootstrap, useCachedStreamBootstrap or readCachedWorkspaceBootstrap/readCachedStreamBootstrap.",
      cast: "INV-72: a cast to '{{name}}' widens a bootstrap read past the type that hides IDB-stored fields. Read stored fields from their IDB store hook.",
      fallback:
        "INV-72: '{{name}}' reads IDB-stored bootstrap fields from the query cache, which is empty on an offline cold start.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const countFallbacks = context.options[0]?.countFallbacks === true

    function readsBootstrap(node, keyArgument) {
      const typeArguments = node.typeArguments ?? node.typeParameters
      return bootstrapTypeName(typeArguments) !== null || isBootstrapKey(sourceCode, queryKeyOf(keyArgument))
    }

    function checkCast(node) {
      const name = bootstrapTypeName(node.typeAnnotation)
      if (name && !insideCacheWrite(node)) context.report({ node, messageId: "cast", data: { name } })
    }

    return {
      CallExpression(node) {
        const name = calleeName(node)
        if (countFallbacks && node.callee.type === "Identifier" && FALLBACKS.has(name)) {
          context.report({ node, messageId: "fallback", data: { name } })
          return
        }
        const clientRead = node.callee.type === "MemberExpression" && CLIENT_READS.has(name)
        const hookRead = node.callee.type === "Identifier" && HOOK_READS.has(name)
        const stateRead =
          node.callee.type === "MemberExpression" &&
          name === "getQueryState" &&
          (bootstrapTypeName(node.typeArguments ?? node.typeParameters) !== null ||
            (readsStateData(node) && isBootstrapKey(sourceCode, node.arguments[0])))
        if (stateRead || ((clientRead || hookRead) && readsBootstrap(node, node.arguments[0]))) {
          context.report({ node, messageId: "rawRead", data: { name } })
        }
      },
      TSAsExpression: checkCast,
      TSTypeAssertion: checkCast,
    }
  },
}
