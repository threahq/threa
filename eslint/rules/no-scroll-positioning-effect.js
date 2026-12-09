import { isFunctionNode, isIdentifierNamed, staticPropertyName, unwrapTsExpression, walk } from "../lib/ast.js"

const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"])
const SCROLL_CALL = /^scroll(To|By|IntoView)/
const SCROLL_OFFSETS = new Set(["scrollTop", "scrollLeft"])

function calleeName(callee) {
  let target = unwrapTsExpression(callee)
  if (target?.type === "ChainExpression") target = unwrapTsExpression(target.expression)
  if (target?.type === "Identifier") return target.name
  if (target?.type === "MemberExpression") return staticPropertyName(target)
  return null
}

function isEffectCall(node) {
  const callee = unwrapTsExpression(node.callee)
  const name =
    callee?.type === "MemberExpression" && isIdentifierNamed(callee.object, "React")
      ? staticPropertyName(callee)
      : callee?.type === "Identifier" && callee.name
  return EFFECT_HOOKS.has(name) && isFunctionNode(unwrapTsExpression(node.arguments[0]))
}

function isDirectScrollOp(node) {
  if (node.type === "CallExpression") return SCROLL_CALL.test(calleeName(node.callee) ?? "")
  if (node.type === "AssignmentExpression") {
    const target = unwrapTsExpression(node.left)
    return target?.type === "MemberExpression" && SCROLL_OFFSETS.has(staticPropertyName(target))
  }
  return false
}

function contains(root, predicate, parent = null) {
  if (!root || typeof root !== "object") return false
  if (Array.isArray(root)) return root.some((child) => contains(child, predicate, parent))
  if (typeof root.type !== "string") return false
  if (predicate(root, parent)) return true
  return Object.keys(root).some((key) => key !== "parent" && contains(root[key], predicate, root))
}

function helperBody(declarator) {
  const init = unwrapTsExpression(declarator.init)
  if (isFunctionNode(init)) return init.body
  if (init?.type === "CallExpression" && calleeName(init.callee) === "useCallback") {
    const callback = unwrapTsExpression(init.arguments[0])
    return isFunctionNode(callback) ? callback.body : null
  }
  return null
}

function scrollHelperNames(program) {
  const names = new Set()
  walk(program, (node) => {
    const named =
      node.type === "FunctionDeclaration" && node.id
        ? [node.id.name, node.body]
        : node.type === "VariableDeclarator" && node.id.type === "Identifier" && [node.id.name, helperBody(node)]
    if (named && named[1] && contains(named[1], isDirectScrollOp)) names.add(named[0])
  })
  return names
}

function isIdentifierReference(node, parent) {
  if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) return false
  if (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return false
  return true
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Scroll-positioning effects are frozen per file; a new one is a StreamLanding variant or a reviewed allowlist change (INV-70)",
    },
    schema: [],
    messages: {
      scrollEffect:
        "This effect positions a scroll container (INV-70). An on-open landing is a StreamLanding variant resolved by resolveStreamLanding, never a second scroll effect. If it is not a landing, add the file to eslint/allowlists/no-scroll-positioning-effect.js with the reason in review.",
    },
  },
  create(context) {
    return {
      Program(program) {
        const helpers = scrollHelperNames(program)
        walk(program, (node) => {
          if (node.type !== "CallExpression" || !isEffectCall(node)) return
          const effect = unwrapTsExpression(node.arguments[0])
          const positions = contains(
            effect.body,
            (inner, parent) =>
              isDirectScrollOp(inner) ||
              (inner.type === "Identifier" && helpers.has(inner.name) && isIdentifierReference(inner, parent))
          )
          if (positions) context.report({ node, messageId: "scrollEffect" })
        })
      },
    }
  },
}
