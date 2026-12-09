import { staticPropertyName, unwrapTsExpression, walk } from "../lib/ast.js"

const MINTING_FUNCTIONS = new Set(["ulid", "randomUUID"])
const PREFIX_END = /[\w-]$/

function isMintingCallee(callee) {
  const target = unwrapTsExpression(callee)
  if (target?.type === "Identifier") return MINTING_FUNCTIONS.has(target.name)
  return target?.type === "MemberExpression" && MINTING_FUNCTIONS.has(staticPropertyName(target))
}

function containsMintingCall(node) {
  let found = false
  walk(node, (child) => {
    if (child.type === "CallExpression" && isMintingCallee(child.callee)) found = true
  })
  return found
}

function isPrefix(node) {
  const target = unwrapTsExpression(node)
  return target?.type !== "Literal" || (typeof target.value === "string" && PREFIX_END.test(target.value))
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Persisted ids and tokens are minted by named helpers in an id owner, never with ulid or randomUUID inline (INV-2)",
    },
    schema: [],
    messages: {
      ulidImport:
        "Only an id owner imports ulid (INV-2): call a named helper from packages/backend-common/src/id.ts, apps/frontend/src/lib/ids.ts or apps/enclave/src/ids.ts, adding one if the prefix is new.",
      inlineMint:
        "A prefixed id is minted inline (INV-2): add a named helper to the id owner (packages/backend-common/src/id.ts, apps/frontend/src/lib/ids.ts or apps/enclave/src/ids.ts) so the prefix has one home.",
    },
  },
  create(context) {
    const checkSource = (node) => {
      if (node.source?.value === "ulid") context.report({ node, messageId: "ulidImport" })
    }
    return {
      ImportDeclaration(node) {
        if (node.importKind !== "type") checkSource(node)
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind !== "type") checkSource(node)
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type") checkSource(node)
      },
      TemplateLiteral(node) {
        if (node.parent?.type === "TaggedTemplateExpression") return
        const prefixed = node.expressions.some((expression, index) => {
          const before = node.quasis[index].value.cooked ?? ""
          return containsMintingCall(expression) && (before === "" ? index > 0 : PREFIX_END.test(before))
        })
        if (prefixed) context.report({ node, messageId: "inlineMint" })
      },
      BinaryExpression(node) {
        if (node.operator === "+" && containsMintingCall(node.right) && isPrefix(node.left)) {
          context.report({ node, messageId: "inlineMint" })
        }
      },
    }
  },
}
