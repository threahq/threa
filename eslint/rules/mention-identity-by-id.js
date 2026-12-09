import { importedName, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const SLUG_KEYED_REPOSITORIES = new Set(["UserRepository", "PersonaRepository", "BotRepository", "StreamRepository"])
const SLUG_LOOKUPS = new Set(["findBySlug", "findBySlugs"])
const SLUG_READERS = new Set(["collectMentionSlugs"])

function unwrap(node) {
  const current = unwrapTsExpression(node)
  return current?.type === "ChainExpression" ? unwrapTsExpression(current.expression) : current
}

function propertyKeyName(property) {
  if (!property.computed && property.key.type === "Identifier") return property.key.name
  return property.key.type === "Literal" && typeof property.key.value === "string" ? property.key.value : null
}

function isNodeAttrs(expression) {
  const node = unwrap(expression)
  if (node?.type === "Identifier") return node.name === "attrs"
  return node?.type === "MemberExpression" && staticPropertyName(node) === "attrs"
}

function destructuringSource(pattern) {
  const parent = pattern.parent
  if (parent?.type === "VariableDeclarator" && parent.id === pattern) return parent.init
  if (parent?.type === "AssignmentExpression" && parent.left === pattern) return parent.right
  if (parent?.type === "AssignmentPattern" && parent.left === pattern) return destructuringSource(parent)
  return null
}

function patternReadsAttrs(pattern) {
  const holder = pattern.parent?.type === "AssignmentPattern" ? pattern.parent.parent : pattern.parent
  if (holder?.type === "Property" && holder.parent?.type === "ObjectPattern") return propertyKeyName(holder) === "attrs"
  const source = destructuringSource(pattern)
  return source !== null && isNodeAttrs(source)
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow reading a mention or channel link's slug, or resolving users, personas, bots and streams by slug (INV-64)",
    },
    schema: [],
    messages: {
      slugRead:
        "A mention's slug is a display label (INV-64). Decide by attrs.id; slugs resolve to ids only in features/mentions.",
      slugLookup:
        "{{ repository }}.{{ method }} resolves an actor or stream by slug (INV-64). Resolve by id; slug lookups belong to features/mentions.",
      slugReader:
        "collectMentionSlugs reads display labels (INV-64). Use collectMentionActorRefs, which keys on the id prefix.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (staticPropertyName(node) === "slug" && isNodeAttrs(node.object)) {
          context.report({ node, messageId: "slugRead" })
        }
      },
      ObjectPattern(node) {
        if (!patternReadsAttrs(node)) return
        for (const property of node.properties) {
          if (property.type === "Property" && propertyKeyName(property) === "slug") {
            context.report({ node: property, messageId: "slugRead" })
          }
        }
      },
      CallExpression(node) {
        const callee = unwrap(node.callee)
        if (callee?.type !== "MemberExpression") return
        const repository = unwrap(callee.object)
        const method = staticPropertyName(callee)
        if (
          repository?.type === "Identifier" &&
          SLUG_KEYED_REPOSITORIES.has(repository.name) &&
          SLUG_LOOKUPS.has(method)
        ) {
          context.report({ node, messageId: "slugLookup", data: { repository: repository.name, method } })
        }
      },
      ImportSpecifier(node) {
        if (node.parent.source.value === "@threahq/prosemirror" && SLUG_READERS.has(importedName(node))) {
          context.report({ node, messageId: "slugReader" })
        }
      },
    }
  },
}
