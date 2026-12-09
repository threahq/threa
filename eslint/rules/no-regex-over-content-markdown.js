import { staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const CONTENT_MARKDOWN_NAMES = new Set(["contentMarkdown", "content_markdown"])
const REGEX_STRING_METHODS = new Set(["match", "matchAll", "replace", "replaceAll", "split", "search"])
const REGEX_METHODS = new Set(["test", "exec"])
const PASS_THROUGH_METHODS = new Set([
  "trim",
  "trimStart",
  "trimEnd",
  "toLowerCase",
  "toUpperCase",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "normalize",
])
const REGEX_NAME = /(?:PATTERN|REGEX|REGEXP|_RE)$|[a-z0-9](?:Pattern|Regex|RegExp|Re)$|^(?:re|regex|regexp|pattern)$/

function unwrap(node) {
  const current = unwrapTsExpression(node)
  return current?.type === "ChainExpression" ? unwrapTsExpression(current.expression) : current
}

function findVariable(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)
    if (variable) return variable
  }
  return null
}

function destructuredKey(name) {
  let node = name.parent
  if (node?.type === "AssignmentPattern" && node.left === name) node = node.parent
  if (node?.type !== "Property" || node.parent?.type !== "ObjectPattern") return null
  if (!node.computed && node.key.type === "Identifier") return node.key.name
  return node.key.type === "Literal" && typeof node.key.value === "string" ? node.key.value : null
}

function isConstInitOf(sourceCode, identifier, predicate, seen) {
  if (seen.has(identifier.name)) return false
  const variable = findVariable(sourceCode, identifier)
  if (!variable) return false
  return variable.defs.some(
    (definition) =>
      definition.type === "Variable" &&
      definition.node.id === definition.name &&
      definition.node.init &&
      predicate(definition.node.init, new Set([...seen, identifier.name]))
  )
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow regex operations over a message's contentMarkdown; structure comes from contentJson (INV-58)",
    },
    schema: [],
    messages: {
      regexOverMarkdown:
        "Regex over contentMarkdown reads structure from the derived markdown (INV-58). Walk contentJson with an extractor from @threahq/prosemirror instead.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode

    function isContentMarkdown(expression, seen = new Set()) {
      const node = unwrap(expression)
      if (!node) return false
      if (node.type === "MemberExpression") return CONTENT_MARKDOWN_NAMES.has(staticPropertyName(node))
      if (node.type === "Identifier") {
        if (CONTENT_MARKDOWN_NAMES.has(node.name)) return true
        const variable = findVariable(sourceCode, node)
        if (variable?.defs.some((definition) => CONTENT_MARKDOWN_NAMES.has(destructuredKey(definition.name)))) {
          return true
        }
        return isConstInitOf(sourceCode, node, isContentMarkdown, seen)
      }
      if (node.type === "LogicalExpression")
        return isContentMarkdown(node.left, seen) || isContentMarkdown(node.right, seen)
      if (node.type === "ConditionalExpression") {
        return isContentMarkdown(node.consequent, seen) || isContentMarkdown(node.alternate, seen)
      }
      if (node.type === "CallExpression") {
        const callee = unwrap(node.callee)
        return (
          callee?.type === "MemberExpression" &&
          PASS_THROUGH_METHODS.has(staticPropertyName(callee)) &&
          isContentMarkdown(callee.object, seen)
        )
      }
      return false
    }

    function isRegex(expression, seen = new Set()) {
      const node = unwrap(expression)
      if (!node) return false
      if (node.type === "Literal") return Boolean(node.regex)
      if (node.type === "NewExpression" || node.type === "CallExpression") {
        return node.callee.type === "Identifier" && node.callee.name === "RegExp"
      }
      if (node.type === "Identifier")
        return REGEX_NAME.test(node.name) || isConstInitOf(sourceCode, node, isRegex, seen)
      if (node.type === "MemberExpression") return REGEX_NAME.test(staticPropertyName(node) ?? "")
      return false
    }

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee?.type !== "MemberExpression") return
        const method = staticPropertyName(callee)
        const [argument] = node.arguments
        const stringOverMarkdown =
          REGEX_STRING_METHODS.has(method) && isContentMarkdown(callee.object) && isRegex(argument)
        const regexOverMarkdown = REGEX_METHODS.has(method) && isRegex(callee.object) && isContentMarkdown(argument)
        if (stringOverMarkdown || regexOverMarkdown) context.report({ node, messageId: "regexOverMarkdown" })
      },
    }
  },
}
