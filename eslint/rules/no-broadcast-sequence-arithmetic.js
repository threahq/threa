import { isIdentifierNamed, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const SEQUENCE_PROPERTIES = new Set(["broadcastSequence", "latestBroadcastSequence"])
const NUMERIC_CONVERSIONS = new Set(["Number", "BigInt", "parseInt", "parseFloat", "sequenceToNum"])
const ARITHMETIC_OPERATORS = new Set(["+", "-", "*", "/", "%", "<", ">", "<=", ">="])

function isBroadcastSequenceRead(node) {
  let current = unwrapTsExpression(node)
  if (current?.type === "LogicalExpression") {
    return isBroadcastSequenceRead(current.left) || isBroadcastSequenceRead(current.right)
  }
  if (current?.type === "ChainExpression") current = unwrapTsExpression(current.expression)
  return current?.type === "MemberExpression" && SEQUENCE_PROPERTIES.has(staticPropertyName(current))
}

function isNumericConversion(callee) {
  const target = unwrapTsExpression(callee)
  if (target?.type === "Identifier") return NUMERIC_CONVERSIONS.has(target.name)
  return (
    target?.type === "MemberExpression" &&
    isIdentifierNamed(target.object, "Number") &&
    ["parseInt", "parseFloat"].includes(staticPropertyName(target))
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Broadcast-sequence gap arithmetic lives only in apps/frontend/src/sync/contiguity.ts (INV-61)",
    },
    schema: [],
    messages: {
      outsideContiguity:
        "Broadcast-sequence arithmetic belongs in sync/contiguity.ts (INV-61): call detectSequenceGap or computeTimelineHoles, so the live-gap path and the hole scan cannot disagree.",
    },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "outsideContiguity" })
    return {
      CallExpression(node) {
        if (isNumericConversion(node.callee) && node.arguments.some(isBroadcastSequenceRead)) report(node)
      },
      UnaryExpression(node) {
        if ((node.operator === "+" || node.operator === "-") && isBroadcastSequenceRead(node.argument)) report(node)
      },
      BinaryExpression(node) {
        if (!ARITHMETIC_OPERATORS.has(node.operator)) return
        if (isBroadcastSequenceRead(node.left) || isBroadcastSequenceRead(node.right)) report(node)
      },
    }
  },
}
