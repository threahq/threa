import { calleeName, findVariable, isFunctionNode, isIdentifierNamed, unwrapTsExpression, walk } from "../lib/ast.js"

const BUTTON_ELEMENT = /^(button|Button)$|MenuItem$/
const PANEL_NAVIGATORS = new Set(["openPanel", "openAtMessage"])

function isNavigationCall(node) {
  if (node?.type !== "CallExpression") {
    return false
  }

  const callee = unwrapTsExpression(node.callee)

  if (isIdentifierNamed(callee, "navigate")) {
    return true
  }

  if (PANEL_NAVIGATORS.has(calleeName(node))) {
    return true
  }

  return (
    callee?.type === "MemberExpression" &&
    !callee.computed &&
    (isIdentifierNamed(callee.property, "push") || isIdentifierNamed(callee.property, "replace")) &&
    (isIdentifierNamed(callee.object, "history") ||
      isIdentifierNamed(callee.object, "router") ||
      isIdentifierNamed(callee.object, "navigate"))
  )
}

function ownCalls(fnNode) {
  const calls = []
  walk(fnNode.body, (node) => {
    if (node.type === "CallExpression") calls.push(node)
  })
  return calls.filter((call) => {
    for (let current = call.parent; current && current !== fnNode; current = current.parent) {
      if (isFunctionNode(current)) return false
    }
    return true
  })
}

function localFunction(sourceCode, identifier) {
  const definition = findVariable(sourceCode, identifier, identifier.name)?.defs[0]
  const node = definition?.node
  if (node?.type === "FunctionDeclaration") return node
  if (node?.type !== "VariableDeclarator") return null
  const init = unwrapTsExpression(node.init)
  if (isFunctionNode(init)) return init
  const callback = unwrapTsExpression(init?.arguments?.[0])
  return init?.type === "CallExpression" && calleeName(init) === "useCallback" && isFunctionNode(callback)
    ? callback
    : null
}

function navigates(sourceCode, fnNode, depth) {
  return ownCalls(fnNode).some((call) => {
    if (isNavigationCall(call)) return true
    const callee = unwrapTsExpression(call.callee)
    if (depth === 0 || callee?.type !== "Identifier") return false
    const target = localFunction(sourceCode, callee)
    return target !== null && target !== fnNode && navigates(sourceCode, target, depth - 1)
  })
}

function handlerOf(sourceCode, expression) {
  const handler = unwrapTsExpression(expression)
  if (isFunctionNode(handler)) return handler
  return handler?.type === "Identifier" ? localFunction(sourceCode, handler) : null
}

export default {
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow navigation inside a button's onClick handler; navigation uses links (INV-40)",
    },
    schema: [],
    messages: {
      navInButton:
        "Navigation belongs in a <Link to={…}>, not a button onClick (INV-40). Reserve buttons for actions; use a link to navigate (a panel opens through <Link to={getPanelUrl(id)}>, wrapped in <Button asChild> for button styling).",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    return {
      JSXOpeningElement(node) {
        const elementName = node.name?.type === "JSXIdentifier" ? node.name.name : null
        if (!elementName || !BUTTON_ELEMENT.test(elementName)) {
          return
        }

        for (const attr of node.attributes) {
          if (attr.type !== "JSXAttribute" || attr.name?.name !== "onClick") {
            continue
          }

          if (attr.value?.type !== "JSXExpressionContainer") {
            continue
          }

          const handler = handlerOf(sourceCode, attr.value.expression)
          if (handler && navigates(sourceCode, handler, 1)) {
            context.report({ node: attr, messageId: "navInButton" })
          }
        }
      },
    }
  },
}
