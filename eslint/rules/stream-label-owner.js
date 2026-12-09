import { isFunctionNode, isIdentifierNamed, staticPropertyName, unwrapTsExpression, walk } from "../lib/ast.js"

const DM_PEERS_NAME = /^(dmPeers|\w+DmPeers)$/
const LABEL_SOURCE_CALLS = new Set(["getStreamName", "streamLabel"])
const CHOICE_OPERATORS = new Set(["??", "||"])
const MAX_ALIAS_DEPTH = 3

function unwrap(node) {
  let current = unwrapTsExpression(node)
  while (current?.type === "ChainExpression") current = unwrapTsExpression(current.expression)
  return current
}

function calleeName(call) {
  const callee = unwrap(call.callee)
  if (callee?.type === "Identifier") return callee.name
  if (callee?.type === "MemberExpression") return staticPropertyName(callee)
  return null
}

function isMemberNamed(node, name) {
  const target = unwrap(node)
  return target?.type === "MemberExpression" && staticPropertyName(target) === name
}

function isDmPeersReceiver(node) {
  const target = unwrap(node)
  if (target?.type === "Identifier") return DM_PEERS_NAME.test(target.name)
  return target?.type === "MemberExpression" && DM_PEERS_NAME.test(staticPropertyName(target) ?? "")
}

function readsStreamId(callback) {
  let reads = false
  walk(callback, (node) => {
    if (node.type === "MemberExpression" && staticPropertyName(node) === "streamId") reads = true
    if (node.type === "Property" && node.parent?.type === "ObjectPattern" && !node.computed) {
      if (isIdentifierNamed(node.key, "streamId")) reads = true
    }
  })
  return reads
}

function isFlattenedChoice(node) {
  if (node?.type === "LogicalExpression") return CHOICE_OPERATORS.has(node.operator)
  return node?.type === "ConditionalExpression"
}

function choiceLeaves(node, leaves = []) {
  const current = unwrap(node)
  if (current?.type === "ConditionalExpression") {
    for (const part of [current.test, current.consequent, current.alternate]) choiceLeaves(part, leaves)
  } else if (current?.type === "LogicalExpression") {
    choiceLeaves(current.left, leaves)
    choiceLeaves(current.right, leaves)
  } else if (current?.type === "TemplateLiteral") {
    for (const part of current.expressions) choiceLeaves(part, leaves)
  } else if (current) {
    leaves.push(current)
  }
  return leaves
}

function isTopLevelChoice(node) {
  let parent = node.parent
  while (
    parent &&
    ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ChainExpression", "TemplateLiteral"].includes(
      parent.type
    )
  ) {
    parent = parent.parent
  }
  return !isFlattenedChoice(parent)
}

function enclosingScopeNode(node) {
  let current = node.parent
  while (current && !isFunctionNode(current) && current.type !== "Program") current = current.parent
  return current
}

function sameFunctionInitializers(scopeNode, name) {
  const inits = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(visit)
    if (typeof node.type !== "string") return
    if (isFunctionNode(node)) return
    if (node.type === "VariableDeclarator" && isIdentifierNamed(node.id, name) && node.init) inits.push(node.init)
    for (const key of Object.keys(node)) if (key !== "parent") visit(node[key])
  }
  visit(scopeNode.body)
  return inits
}

function isLabelSource(node, scopeNode, depth) {
  const current = unwrap(node)
  if (!current) return false
  if (current.type === "CallExpression") return LABEL_SOURCE_CALLS.has(calleeName(current))
  if (current.type === "MemberExpression") return staticPropertyName(current) === "displayName"
  if (current.type === "LogicalExpression") {
    return isLabelSource(current.left, scopeNode, depth) || isLabelSource(current.right, scopeNode, depth)
  }
  if (current.type === "ConditionalExpression") {
    return isLabelSource(current.consequent, scopeNode, depth) || isLabelSource(current.alternate, scopeNode, depth)
  }
  if (current.type === "Identifier" && depth < MAX_ALIAS_DEPTH && scopeNode) {
    return sameFunctionInitializers(scopeNode, current.name).some((init) => isLabelSource(init, scopeNode, depth + 1))
  }
  return false
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Stream labels and the DM peer lookup are resolved only in apps/frontend/src/lib/streams.ts",
    },
    schema: [],
    messages: {
      dmPeerLookup:
        "Resolve a DM peer with findDmPeerUserId(streamId, dmPeers) from @/lib/streams: the peer lookup has one owner, so a stale or missing dmPeers row is handled the same everywhere.",
      slugOrDisplayName:
        "Don't choose between .slug and .displayName by hand: streamLabel, getStreamName or streamBareName from @/lib/streams owns which field names a stream.",
      fallbackTail:
        "Don't append streamFallbackLabel to a resolved stream name: streamLabel(stream, context) from @/lib/streams is that fallback, already applied.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee?.type !== "MemberExpression" || staticPropertyName(callee) !== "find") return
        if (!isDmPeersReceiver(callee.object)) return
        if (node.arguments[0] && readsStreamId(node.arguments[0])) context.report({ node, messageId: "dmPeerLookup" })
      },
      "ConditionalExpression, LogicalExpression"(node) {
        if (node.type === "LogicalExpression" && !CHOICE_OPERATORS.has(node.operator)) return
        if (node.type === "LogicalExpression") {
          const right = unwrap(node.right)
          if (right?.type === "CallExpression" && calleeName(right) === "streamFallbackLabel") {
            if (isLabelSource(node.left, enclosingScopeNode(node), 0)) {
              context.report({ node, messageId: "fallbackTail" })
              return
            }
          }
        }
        if (!isTopLevelChoice(node)) return
        const leaves = choiceLeaves(node)
        if (
          leaves.some((leaf) => isMemberNamed(leaf, "slug")) &&
          leaves.some((leaf) => isMemberNamed(leaf, "displayName"))
        ) {
          context.report({ node, messageId: "slugOrDisplayName" })
        }
      },
    }
  },
}
