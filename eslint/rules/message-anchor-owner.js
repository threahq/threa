import { staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

function staticString(expression) {
  const node = unwrapTsExpression(expression)
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Whether an id or a stream's anchor names a message is decided only by isMessageId, anchorMessageId and threadOpeningId in @threahq/record",
    },
    schema: [],
    messages: {
      prefixByHand:
        "Don't test for the msg_ prefix by hand: isMessageId(id), anchorMessageId(stream) or threadOpeningId(stream) from @threahq/record decides it. A thread's opening message is found through that one owner, and through MessageWindows or findThreadOpening in the backend, so every reader treats it the same way.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrapTsExpression(node.callee)
        if (callee?.type !== "MemberExpression" || staticPropertyName(callee) !== "startsWith") return
        if (staticString(node.arguments[0]) === "msg_") context.report({ node, messageId: "prefixByHand" })
      },
    }
  },
}
