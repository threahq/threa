import { staticPropertyName, unwrapTsExpression } from "../lib/ast.js"
import { resolveConstInit } from "../lib/sql.js"

const TRANSACTION_CONTROL = /^\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE)\b/i
const TRANSACTION_OPENERS = new Set(["withTransaction", "withClient"])
const POOL_NAME = /pool/i
const QUERIER_NAMES = new Set(["db", "querier"])
const ADVISORY_XACT_LOCK = /\bpg_(?:try_)?advisory_xact_lock\b/i

function leadingText(sourceCode, expression, hops = 0) {
  const node = unwrapTsExpression(expression)
  if (!node) return null
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null
  if (node.type === "TemplateLiteral") return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  if (node.type === "TaggedTemplateExpression") return leadingText(sourceCode, node.quasi, hops)
  if (node.type === "ObjectExpression") {
    const text = node.properties.find(
      (property) => property.type === "Property" && !property.computed && property.key.name === "text"
    )
    return text ? leadingText(sourceCode, text.value, hops) : null
  }
  if (node.type === "Identifier" && hops < 2)
    return leadingText(sourceCode, resolveConstInit(sourceCode, node), hops + 1)
  return null
}

function calleeName(callee) {
  const node = unwrapTsExpression(callee)
  if (node?.type === "Identifier") return node.name
  if (node?.type === "MemberExpression") return staticPropertyName(node)
  return null
}

function chainNames(expression) {
  const names = []
  let node = unwrapTsExpression(expression)
  while (node) {
    if (node.type === "Identifier") {
      names.push(node.name)
      break
    }
    if (node.type !== "MemberExpression") break
    const name = staticPropertyName(node)
    if (name) names.push(name)
    node = unwrapTsExpression(node.object)
  }
  return names
}

function isPoolCheckout(node) {
  const callee = unwrapTsExpression(node.callee)
  if (callee?.type !== "MemberExpression" || staticPropertyName(callee) !== "connect" || node.arguments.length > 0) {
    return false
  }
  const names = chainNames(callee.object)
  return names.some((name) => POOL_NAME.test(name)) || QUERIER_NAMES.has(names[0])
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Only packages/backend-common/src/db opens, commits or rolls back transactions, checks out pooled connections or derives advisory lock keys (INV-6, INV-35)",
    },
    schema: [
      {
        type: "object",
        properties: { connectHolders: { type: "array", items: { type: "string", minLength: 1 } } },
        additionalProperties: false,
      },
    ],
    messages: {
      transactionControl:
        "Transaction control belongs to withTransaction (INV-6): pass { isolation, readOnly, lockTimeout } instead of issuing {{statement}} by hand. Returning commits, throwing rolls back, and a PoolClient nests as a savepoint.",
      repositoryTransaction:
        "Repositories never open a transaction or take a connection (INV-6): take a PoolClient and let the service wrap the call in {{opener}}.",
      poolCheckout:
        "Check out connections through withClient or withTransaction (INV-6, INV-41): they release the connection, retry dead ones and mark the async context as holding it. Long-lived LISTEN and session-lock holders are listed in connectHolders.",
      advisoryLock:
        "Take transaction-scoped advisory locks through advisoryXactLock(db, namespace, ...parts) or advisoryXactLockKeys (INV-35, INV-37): one key derivation keeps every holder of a lock on the same key.",
    },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/")
    const isRepository = /repository\.ts$/.test(filename)
    const connectHolders = context.options[0]?.connectHolders ?? []
    const holdsConnections = connectHolders.some((holder) => filename.endsWith(holder))
    const sourceCode = context.sourceCode

    function reportAdvisoryLock(node, text) {
      if (ADVISORY_XACT_LOCK.test(text)) context.report({ node, messageId: "advisoryLock" })
    }

    return {
      Literal(node) {
        if (typeof node.value === "string") reportAdvisoryLock(node, node.value)
      },
      TemplateElement(node) {
        reportAdvisoryLock(node, node.value.raw)
      },
      CallExpression(node) {
        const name = calleeName(node.callee)
        if (name === "query" && node.arguments.length > 0) {
          const text = leadingText(sourceCode, node.arguments[0])
          const statement = text?.match(TRANSACTION_CONTROL)?.[0].trim()
          if (statement)
            context.report({ node, messageId: "transactionControl", data: { statement: statement.toUpperCase() } })
          return
        }
        if (isRepository && TRANSACTION_OPENERS.has(name)) {
          context.report({ node, messageId: "repositoryTransaction", data: { opener: name } })
          return
        }
        if (!holdsConnections && isPoolCheckout(node)) context.report({ node, messageId: "poolCheckout" })
      },
    }
  },
}
