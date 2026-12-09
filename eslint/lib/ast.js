export function isIdentifierNamed(node, name) {
  return node?.type === "Identifier" && node.name === name
}

export function isFunctionNode(node) {
  return (
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  )
}

export function isPascalCaseName(name) {
  return typeof name === "string" && /^[A-Z][A-Za-z0-9]*$/.test(name)
}

const TS_WRAPPERS = ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"]
const COMPONENT_WRAPPERS = new Set(["memo", "forwardRef", "useCallback"])

export function calleeName(call) {
  const callee = unwrapTsExpression(call?.callee)
  if (callee?.type === "Identifier") return callee.name
  if (callee?.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
    return callee.property.name
  }
  return null
}

export function isUseMemoCallback(node) {
  const parent = node?.parent
  return parent?.type === "CallExpression" && parent.arguments[0] === node && calleeName(parent) === "useMemo"
}

export function getFunctionName(node) {
  if (!node) return null

  if ((node.type === "FunctionDeclaration" || node.type === "FunctionExpression") && node.id) {
    return node.id.name
  }

  if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression") {
    return null
  }

  let current = node
  for (;;) {
    const parent = current.parent
    if (TS_WRAPPERS.includes(parent?.type)) {
      current = parent
    } else if (
      parent?.type === "CallExpression" &&
      parent.arguments[0] === current &&
      COMPONENT_WRAPPERS.has(calleeName(parent))
    ) {
      current = parent
    } else if (parent?.type === "ArrowFunctionExpression" && parent.body === current && isUseMemoCallback(parent)) {
      current = parent.parent
    } else {
      break
    }
  }

  const declarator = current.parent
  return declarator?.type === "VariableDeclarator" && declarator.init === current && declarator.id.type === "Identifier"
    ? declarator.id.name
    : null
}

function isJsxValue(node) {
  const current = unwrapTsExpression(node)
  switch (current?.type) {
    case "JSXElement":
    case "JSXFragment":
      return true
    case "ParenthesizedExpression":
      return isJsxValue(current.expression)
    case "ConditionalExpression":
      return isJsxValue(current.consequent) || isJsxValue(current.alternate)
    case "LogicalExpression":
      return isJsxValue(current.left) || isJsxValue(current.right)
    default:
      return false
  }
}

export function functionReturnsJsx(node) {
  if (!node) return false

  if (node.type === "ArrowFunctionExpression" && isJsxValue(node.body)) {
    return true
  }

  if (!node.body || node.body.type !== "BlockStatement") {
    return false
  }

  const queue = [...node.body.body]

  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) continue

    if (isFunctionNode(current)) {
      continue
    }

    if (current.type === "ReturnStatement") {
      if (isJsxValue(current.argument)) {
        return true
      }
      continue
    }

    if (current.type === "BlockStatement") {
      queue.push(...current.body)
      continue
    }

    for (const [key, value] of Object.entries(current)) {
      if (key === "parent") {
        continue
      }

      if (!value) continue
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item?.type) queue.push(item)
        }
      } else if (value.type) {
        queue.push(value)
      }
    }
  }

  return false
}

export function isComponentFunction(node) {
  const name = getFunctionName(node)
  return isPascalCaseName(name) && functionReturnsJsx(node)
}

export function isHookFunction(node) {
  const name = getFunctionName(node)
  return typeof name === "string" && /^use[A-Z0-9]/.test(name)
}

export function getNearestComponentOrHook(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index]
    if (isFunctionNode(ancestor) && (isComponentFunction(ancestor) || isHookFunction(ancestor))) {
      return ancestor
    }
  }

  return null
}

export function findVariable(sourceCode, node, name) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name)
    if (variable) return variable
  }
  return null
}

export function walk(node, visit) {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node.type !== "string") return
  visit(node)
  for (const key of Object.keys(node)) {
    if (key === "parent") continue
    walk(node[key], visit)
  }
}

export function staticPropertyName(member) {
  const key = member.property
  if (!member.computed) return key.type === "Identifier" ? key.name : null
  if (key.type === "Literal" && typeof key.value === "string") return key.value
  if (key.type === "TemplateLiteral" && key.expressions.length === 0) return key.quasis[0].value.cooked
  return null
}

export function importedName(specifier) {
  return specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
}

export function unwrapTsExpression(node) {
  let current = node
  while (TS_WRAPPERS.includes(current?.type)) {
    current = current.expression
  }
  return current
}

export function importAliases(program) {
  const aliases = new Map()
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier") aliases.set(specifier.local.name, importedName(specifier))
    }
  }
  return aliases
}
