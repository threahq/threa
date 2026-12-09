import { importAliases, isFunctionNode, staticPropertyName, unwrapTsExpression, walk } from "../lib/ast.js"
import { repositoryBatchMethods } from "../lib/repository-batch-methods.js"

const LOOPS = new Set(["ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement"])
const RETRY_COUNTER = /attempt|retr|tries/i

function enclosingLoop(node) {
  let child = node
  for (let current = node.parent; current; child = current, current = current.parent) {
    if (isFunctionNode(current)) return null
    if (LOOPS.has(current.type) && child === current.body) return current
  }
  return null
}

function ownBody(loop) {
  const nodes = []
  const collect = (node) => {
    nodes.push(node)
    for (const key of Object.keys(node)) {
      if (key === "parent") continue
      const value = node[key]
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child.type === "string" && !isFunctionNode(child) && !LOOPS.has(child.type)) collect(child)
      }
    }
  }
  collect(loop.body)
  return nodes
}

function isRetryLoop(loop) {
  if (loop.type === "ForStatement" && loop.init?.type === "VariableDeclaration") {
    return loop.init.declarations.some(
      (declarator) => declarator.id.type === "Identifier" && RETRY_COUNTER.test(declarator.id.name)
    )
  }
  if (loop.type === "ForOfStatement" || loop.type === "ForInStatement") return false
  return ownBody(loop).some(
    (node) =>
      node.type === "CatchClause" &&
      ownBody({ body: node.body }).some((inner) => inner.type === "ContinueStatement" && inner.label === null)
  )
}

function identifiersIn(nodes) {
  const names = new Set()
  for (const node of nodes) walk(node, (inner) => inner.type === "Identifier" && names.add(inner.name))
  return names
}

function walksAChain(loop, call) {
  const argumentNames = identifiersIn(call.arguments)
  return ownBody(loop).some(
    (node) =>
      node.type === "AssignmentExpression" && node.left.type === "Identifier" && argumentNames.has(node.left.name)
  )
}

export default {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "A loop never awaits a single-row repository method when the repository has its set-based sibling (INV-56)",
    },
    schema: [
      {
        type: "object",
        properties: {
          batchMethods: {
            type: "object",
            additionalProperties: { type: "object", additionalProperties: { type: "string" } },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      rowCall:
        "{{repository}}.{{method}} runs once per iteration, and {{repository}}.{{sibling}} does the whole set in one round-trip (INV-56). Collect the rows in the loop and call {{sibling}} once after it. A loop where each read needs the previous result takes `// eslint-disable-next-line threa/no-row-call-in-loop-with-batch-sibling -- <why it is sequential>`.",
    },
  },
  create(context) {
    const batchMethods = context.options[0]?.batchMethods ?? repositoryBatchMethods
    let aliases = new Map()
    return {
      Program(program) {
        aliases = importAliases(program)
      },
      AwaitExpression(node) {
        const call = unwrapTsExpression(node.argument)
        if (call?.type !== "CallExpression") return
        const callee = unwrapTsExpression(call.callee)
        if (callee?.type !== "MemberExpression" || callee.object.type !== "Identifier") return
        const repository = aliases.get(callee.object.name) ?? callee.object.name
        const method = staticPropertyName(callee)
        const sibling = method ? batchMethods[repository]?.[method] : undefined
        if (!sibling) return
        const loop = enclosingLoop(node)
        if (!loop || isRetryLoop(loop) || walksAChain(loop, call)) return
        context.report({ node: call, messageId: "rowCall", data: { repository, method, sibling } })
      },
    }
  },
}
