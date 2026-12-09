import { calleeName, isFunctionNode, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const ALLOW_MARKER = /^\s*INV-11-allow:\s*\S/
const LOG_METHODS = new Set(["trace", "debug", "info", "warn", "error", "fatal", "log"])
const LOGGER_NAME = /^(console|log|logger|.*Logger)$/
const REPORT_CALLS = new Set(["captureException", "reportError"])
const CLEANUP_CALLEES = new Set(["release", "close", "destroy", "unlink", "cancel", "stop", "end"])
const PROMISE_CHAIN = new Set(["then", "finally"])

function walkOwnBody(node, visit) {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const child of node) walkOwnBody(child, visit)
    return
  }
  if (typeof node.type !== "string") return
  visit(node)
  if (isFunctionNode(node)) return
  for (const key of Object.keys(node)) {
    if (key === "parent") continue
    walkOwnBody(node[key], visit)
  }
}

function contains(root, predicate) {
  let found = false
  walkOwnBody(root, (node) => {
    if (!found && predicate(node)) found = true
  })
  return found
}

function receiverName(node) {
  const receiver = unwrapTsExpression(node)
  if (receiver?.type === "Identifier") return receiver.name
  if (receiver?.type === "MemberExpression") return staticPropertyName(receiver)
  if (receiver?.type === "CallExpression" && receiver.callee.type === "MemberExpression") {
    if (staticPropertyName(receiver.callee) === "child") return receiverName(receiver.callee.object)
  }
  return null
}

function isLogOrReport(node) {
  if (node.type !== "CallExpression") return false
  const callee = unwrapTsExpression(node.callee)
  if (callee?.type === "MemberExpression" && LOG_METHODS.has(staticPropertyName(callee))) {
    return LOGGER_NAME.test(receiverName(callee.object) ?? "")
  }
  return REPORT_CALLS.has(calleeName(node))
}

function isRollbackQuery(call) {
  const first = call.arguments[0]
  if (first?.type === "TemplateLiteral") return /^\s*ROLLBACK\b/i.test(first.quasis[0].value.cooked)
  return first?.type === "Literal" && typeof first.value === "string" && /^\s*ROLLBACK\b/i.test(first.value)
}

function isCleanupCall(node) {
  const call = unwrapTsExpression(node)
  if (call?.type !== "CallExpression") return false
  return CLEANUP_CALLEES.has(calleeName(call)) || isRollbackQuery(call)
}

function promiseProducer(catchCall) {
  let receiver = unwrapTsExpression(catchCall.callee.object)
  while (
    receiver?.type === "CallExpression" &&
    receiver.callee.type === "MemberExpression" &&
    PROMISE_CHAIN.has(staticPropertyName(receiver.callee))
  ) {
    receiver = unwrapTsExpression(receiver.callee.object)
  }
  return receiver
}

function awaitsNonCleanupWork(block) {
  let work = false
  walkOwnBody(block, (node) => {
    if (node.type === "AwaitExpression" && !isCleanupCall(node.argument)) work = true
    if (node.type === "ForOfStatement" && node.await) work = true
  })
  return work
}

function isLiteralValue(node) {
  const value = unwrapTsExpression(node)
  if (!value) return true
  if (value.type === "Literal") return true
  if (value.type === "Identifier") return value.name === "undefined"
  if (value.type === "UnaryExpression") return value.operator === "void" || isLiteralValue(value.argument)
  if (value.type === "TemplateLiteral") return value.expressions.length === 0
  if (value.type === "ArrayExpression") return value.elements.every((element) => element && isLiteralValue(element))
  if (value.type === "ObjectExpression") {
    return value.properties.every((property) => property.type === "Property" && isLiteralValue(property.value))
  }
  return false
}

function isNoOpCallback(node) {
  const callback = unwrapTsExpression(node)
  if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression") return false
  if (callback.body.type !== "BlockStatement") return isLiteralValue(callback.body)
  return callback.body.body.every(
    (statement) =>
      (statement.type === "ReturnStatement" && isLiteralValue(statement.argument)) ||
      (statement.type === "ExpressionStatement" && isLiteralValue(statement.expression))
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "A catch around awaited I/O rethrows, logs or inspects its error, and a .catch() callback is never an empty or literal default, unless marked INV-11-allow",
    },
    schema: [],
    messages: {
      silentCatch:
        "Silent catch (INV-11): this catch drops the error from awaited work. Rethrow it, log it with its cause, or narrow on the bound error. A deliberate best-effort swallow carries `// INV-11-allow: <reason>` inside the catch.",
      silentPromiseCatch:
        "Silent .catch() (INV-11): this callback turns any failure into a quiet default. Log the error, narrow on it, or mark a deliberate best-effort swallow with `// INV-11-allow: <reason>`.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const markers = sourceCode.getAllComments().filter((comment) => ALLOW_MARKER.test(comment.value))
    const ownLine = (comment) =>
      sourceCode.lines[comment.loc.start.line - 1].slice(0, comment.loc.start.column).trim() === ""

    function allowed(node, line) {
      return markers.some(
        (comment) =>
          (comment.range[0] >= node.range[0] && comment.range[1] <= node.range[1]) ||
          (ownLine(comment) ? comment.loc.end.line === line - 1 : comment.loc.start.line === line)
      )
    }

    return {
      CatchClause(node) {
        if (!awaitsNonCleanupWork(node.parent.block)) return
        if (contains(node.body, (child) => child.type === "ThrowStatement" || isLogOrReport(child))) return
        if (node.param && sourceCode.getDeclaredVariables(node).some((variable) => variable.references.length > 0)) {
          return
        }
        if (allowed(node, node.loc.start.line)) return
        context.report({ node, messageId: "silentCatch" })
      },
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression" || staticPropertyName(node.callee) !== "catch") return
        if (node.arguments.length !== 1 || !isNoOpCallback(node.arguments[0])) return
        if (isCleanupCall(promiseProducer(node))) return
        if (allowed(node.arguments[0], node.callee.property.loc.start.line)) return
        context.report({ node: node.callee.property, messageId: "silentPromiseCatch" })
      },
    }
  },
}
