import { staticPropertyName } from "../lib/ast.js"

const BODY_METHODS = new Set(["json", "send"])
const HEADER_METHODS = new Set(["type", "set"])
const ALLOW_MARKER = /^\s*INV-32-allow:\s*\S/

function chainedMethodCall(node, names) {
  return (
    node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    names.has(staticPropertyName(node.callee))
  )
}

function statusCallBehind(bodyCall) {
  let receiver = bodyCall.callee.object
  while (chainedMethodCall(receiver, HEADER_METHODS)) receiver = receiver.callee.object
  return chainedMethodCall(receiver, new Set(["status"])) ? receiver : null
}

function isErrorStatus(statusArgument) {
  if (statusArgument?.type !== "Literal" || typeof statusArgument.value !== "number") return true
  return statusArgument.value >= 400
}

function hasAllowMarker(sourceCode, node) {
  const line = node.loc.start.line
  return sourceCode
    .getAllComments()
    .some(
      (comment) =>
        ALLOW_MARKER.test(comment.value) && (comment.loc.end.line === line - 1 || comment.loc.start.line === line)
    )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Error responses are thrown as HttpError and formatted only by backend-common's error handler (INV-32)",
    },
    schema: [],
    messages: {
      errorBody:
        "Throw new HttpError(message, { status, code }) instead of writing an error status with a body; the shared error handler formats every error (INV-32). Protocol-mandated bodies take an `INV-32-allow: <reason>` comment.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      CallExpression(node) {
        if (!chainedMethodCall(node, BODY_METHODS)) return
        const statusCall = statusCallBehind(node)
        if (!statusCall || !isErrorStatus(statusCall.arguments[0])) return
        if (hasAllowMarker(sourceCode, node)) return
        context.report({ node, messageId: "errorBody" })
      },
    }
  },
}
