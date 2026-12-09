import { findVariable, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const RAW_MARKDOWN_NAMES = new Set([
  "contentMarkdown",
  "contentPreview",
  "bodyMarkdown",
  "descriptionMarkdown",
  "promptMarkdown",
  "markdownContent",
  "markdown",
])
const PREVIEW_OWNERS = new Set(["lastMessagePreview"])
const TEXT_ATTRIBUTES = new Set(["title", "aria-label", "alt", "placeholder", "label", "description"])
const PASS_THROUGH_METHODS = new Set(["slice", "substring", "substr", "trim", "trimStart", "trimEnd"])
const MAX_ALIAS_DEPTH = 3

function unwrap(node) {
  const current = unwrapTsExpression(node)
  return current?.type === "ChainExpression" ? unwrapTsExpression(current.expression) : current
}

function bindingKey(name) {
  const property = name.parent?.type === "AssignmentPattern" ? name.parent.parent : name.parent
  if (property?.type !== "Property" || property.computed) return null
  return property.key.type === "Identifier" ? property.key.name : String(property.key.value)
}

function bindingCarries(sourceCode, identifier, names, initCarries) {
  const definition = findVariable(sourceCode, identifier, identifier.name)?.defs[0]
  if (!definition) return false
  const key = bindingKey(definition.name)
  if (key !== null) return names.has(key)
  if (definition.type === "Parameter") return names.has(identifier.name)
  const declarator = definition.node
  return declarator?.type === "VariableDeclarator" && declarator.id === definition.name && initCarries(declarator.init)
}

function isPreviewOwner(sourceCode, node, depth) {
  const owner = unwrap(node)
  if (owner?.type === "MemberExpression") return PREVIEW_OWNERS.has(staticPropertyName(owner))
  return (
    owner?.type === "Identifier" &&
    bindingCarries(
      sourceCode,
      owner,
      PREVIEW_OWNERS,
      (init) => depth < MAX_ALIAS_DEPTH && isPreviewOwner(sourceCode, init, depth + 1)
    )
  )
}

function isRawMarkdownMember(sourceCode, member, depth) {
  const name = staticPropertyName(member)
  return RAW_MARKDOWN_NAMES.has(name) || (name === "content" && isPreviewOwner(sourceCode, member.object, depth))
}

function isRawMarkdownBinding(sourceCode, identifier, depth) {
  return bindingCarries(
    sourceCode,
    identifier,
    RAW_MARKDOWN_NAMES,
    (init) => depth < MAX_ALIAS_DEPTH && rawMarkdownLeaf(sourceCode, init, depth + 1) !== null
  )
}

function rawMarkdownLeaf(sourceCode, node, depth = 0) {
  const current = unwrapTsExpression(node)
  switch (current?.type) {
    case "ChainExpression":
    case "ParenthesizedExpression":
      return rawMarkdownLeaf(sourceCode, current.expression, depth)
    case "LogicalExpression":
      return current.operator === "&&"
        ? rawMarkdownLeaf(sourceCode, current.right, depth)
        : (rawMarkdownLeaf(sourceCode, current.left, depth) ?? rawMarkdownLeaf(sourceCode, current.right, depth))
    case "ConditionalExpression":
      return (
        rawMarkdownLeaf(sourceCode, current.consequent, depth) ?? rawMarkdownLeaf(sourceCode, current.alternate, depth)
      )
    case "TemplateLiteral":
      for (const expression of current.expressions) {
        const leaf = rawMarkdownLeaf(sourceCode, expression, depth)
        if (leaf) return leaf
      }
      return null
    case "CallExpression": {
      const callee = unwrapTsExpression(current.callee)
      return callee?.type === "MemberExpression" && PASS_THROUGH_METHODS.has(staticPropertyName(callee))
        ? rawMarkdownLeaf(sourceCode, callee.object, depth)
        : null
    }
    case "MemberExpression":
      return isRawMarkdownMember(sourceCode, current, depth) ? current : null
    case "Identifier":
      return isRawMarkdownBinding(sourceCode, current, depth) ? current : null
    default:
      return null
  }
}

function attributeName(attribute) {
  const name = attribute.name
  return name?.type === "JSXIdentifier" ? name.name : null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Raw markdown never renders as JSX text or a text attribute without stripMarkdownToInline/truncateContent or a markdown renderer (INV-60)",
    },
    schema: [],
    messages: {
      rawMarkdown:
        "Raw markdown rendered as text shows its syntax to users (INV-60). Route it through stripMarkdownToInline() (@/lib/markdown/strip) or truncateContent(), or render it with a markdown renderer.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    return {
      JSXExpressionContainer(node) {
        const parent = node.parent
        const textChild = parent?.type === "JSXElement" || parent?.type === "JSXFragment"
        if (!textChild && !(parent?.type === "JSXAttribute" && TEXT_ATTRIBUTES.has(attributeName(parent)))) return
        const leaf = rawMarkdownLeaf(sourceCode, node.expression)
        if (leaf) context.report({ node: leaf, messageId: "rawMarkdown" })
      },
    }
  },
}
