import {
  getFunctionName,
  isFunctionNode,
  isPascalCaseName,
  staticPropertyName,
  unwrapTsExpression,
  walk,
} from "../lib/ast.js"

const LISTENER_METHODS = new Set(["on", "once"])
const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect"])
const ALLOW_MARKER = /^\s*INV-53-allow:\s*\S/

function unwrap(node) {
  const current = unwrapTsExpression(node)
  return current?.type === "ChainExpression" ? unwrapTsExpression(current.expression) : current
}

function staticString(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

function callName(node) {
  const callee = unwrap(node?.callee)
  if (callee?.type === "Identifier") return callee.name
  if (callee?.type === "MemberExpression") return staticPropertyName(callee)
  return null
}

function containsCallNamed(root, name) {
  let found = false
  walk(root, (node) => {
    if (!found && node.type === "CallExpression" && callName(node) === name) found = true
  })
  return found
}

function isHookOrComponent(node) {
  const name = getFunctionName(node)
  return typeof name === "string" && (/^use[A-Z0-9]/.test(name) || isPascalCaseName(name))
}

function findDeclarator(ancestors, name) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index]
    const statements = ancestor.type === "BlockStatement" || ancestor.type === "Program" ? ancestor.body : []
    for (const statement of statements) {
      if (statement.type !== "VariableDeclaration") continue
      const declarator = statement.declarations.find(
        (candidate) => candidate.id.type === "Identifier" && candidate.id.name === name
      )
      if (declarator) return declarator
    }
  }
  return null
}

function isGatedSource(receiver, ancestors) {
  const target = unwrap(receiver)
  if (containsCallNamed(target, "getLiveEventSource")) return true
  if (target?.type !== "Identifier") return false
  const declarator = findDeclarator(ancestors, target.name)
  return declarator?.init != null && containsCallNamed(declarator.init, "getLiveEventSource")
}

function reconnectCountNames(hook) {
  const names = new Set()
  walk(hook.body, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      callName(unwrap(node.init)) === "useSocketReconnectCount"
    ) {
      names.add(node.id.name)
    }
  })
  return names
}

function rearmsOnReconnect(hook) {
  const names = reconnectCountNames(hook)
  if (names.size === 0) return false
  let found = false
  walk(hook.body, (node) => {
    if (found || node.type !== "CallExpression" || !EFFECT_HOOKS.has(callName(node))) return
    const deps = unwrap(node.arguments[1])
    if (deps?.type !== "ArrayExpression") return
    found = deps.elements.some((element) => element?.type === "Identifier" && names.has(element.name))
  })
  return found
}

function statementOf(node, ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    if (ancestors[index].type.endsWith("Statement") || ancestors[index].type === "VariableDeclaration") {
      return ancestors[index]
    }
  }
  return node
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "A domain socket listener outside the sync layer binds through the gated live event source or re-arms on reconnect (INV-53)",
    },
    schema: [],
    messages: {
      staleListener:
        "'{{event}}' is bound to the raw socket, so whatever it missed while disconnected stays missed (INV-53). Bind through syncEngine.getLiveEventSource() so catch-up replays it, list useSocketReconnectCount() in an effect's deps in this hook so a reconnect re-reads, or mark the line `// INV-53-allow: <reason>`.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const allowedLines = new Set(
      sourceCode
        .getAllComments()
        .filter((comment) => ALLOW_MARKER.test(comment.value))
        .map((comment) => comment.loc.end.line)
    )
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee?.type !== "MemberExpression" || !LISTENER_METHODS.has(staticPropertyName(callee))) return
        const event = staticString(node.arguments[0])
        if (event === null || !event.includes(":") || event.startsWith("voice:")) return
        const receiver = unwrap(callee.object)
        if (receiver?.type === "MemberExpression" && staticPropertyName(receiver) === "io") return

        const ancestors = sourceCode.getAncestors(node)
        if (isGatedSource(receiver, ancestors)) return
        const hook = [...ancestors]
          .reverse()
          .find((ancestor) => isFunctionNode(ancestor) && isHookOrComponent(ancestor))
        if (hook && rearmsOnReconnect(hook)) return
        const line = statementOf(node, ancestors).loc.start.line
        if (allowedLines.has(line - 1) || allowedLines.has(line)) return

        context.report({ node, messageId: "staleListener", data: { event } })
      },
    }
  },
}
