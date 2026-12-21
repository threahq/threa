import { staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const WINDOW_READS = new Set(["list", "findSurrounding", "listLatestByIdsBefore", "findThreadRoot"])

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "A window of a stream's messages is read through MessageWindows, which hands back the thread's opening with it",
    },
    schema: [],
    messages: {
      windowByHand:
        "Read a window of messages through MessageWindows (features/messaging): it returns the window with the thread's opening message, which a thread's first replies need. Use the opening or drop it explicitly. A reader that must not go through it belongs in eslint/allowlists/message-window-owner.js with its reason.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrapTsExpression(node.callee)
        if (callee?.type !== "MemberExpression" || !WINDOW_READS.has(staticPropertyName(callee))) return
        const receiver = unwrapTsExpression(callee.object)
        if (receiver?.type === "Identifier" && receiver.name === "MessageRepository") {
          context.report({ node, messageId: "windowByHand" })
        }
      },
    }
  },
}
