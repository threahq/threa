import { importedName, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const TOAST_SOURCE = /^(sonner|@\/lib\/sonner-module|(\.\.?\/)+(lib\/)?sonner-module)$/
const ALLOW_MARKER = /^\s*INV-63-allow:\s*\S/

function keyName(property) {
  if (property.type !== "Property" || property.computed) return null
  return property.key.type === "Identifier" ? property.key.name : property.key.value
}

function objectProperty(node, name) {
  const object = unwrapTsExpression(node)
  if (object?.type !== "ObjectExpression") return undefined
  return object.properties.find((property) => keyName(property) === name)
}

function isObjectLiteral(node) {
  return unwrapTsExpression(node)?.type === "ObjectExpression"
}

function successStyled(call, method) {
  if (method === "success") return true
  if (method === "promise") {
    const options = call.arguments[1]
    return options !== undefined && (!isObjectLiteral(options) || objectProperty(options, "success") !== undefined)
  }
  if (method === null) return objectProperty(call.arguments[1], "action") === undefined
  return false
}

function toastCall(reference) {
  const parent = reference.parent
  if (parent?.type === "CallExpression" && parent.callee === reference) return { call: parent, method: null }
  if (parent?.type !== "MemberExpression" || parent.object !== reference) return null
  const call = parent.parent
  if (call?.type !== "CallExpression" || call.callee !== parent) return null
  return { call, method: staticPropertyName(parent) }
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "No success-styled sonner toast (toast.success, toast.promise with success, a bare toast() without an action) without an INV-63-allow justification",
    },
    schema: [],
    messages: {
      successToast:
        "Success is silent (INV-63): the UI already shows the result, so drop this toast. An action with no other on-screen signal confirms in place (swap the trigger's icon to a checkmark). Only an anchor-less surface keeps it, marked `// INV-63-allow: <reason>`.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const ownLine = (comment) =>
      sourceCode.lines[comment.loc.start.line - 1].slice(0, comment.loc.start.column).trim() === ""
    const allowedLines = new Set(
      sourceCode
        .getAllComments()
        .filter((comment) => ALLOW_MARKER.test(comment.value))
        .flatMap((comment) => (ownLine(comment) ? [comment.loc.end.line + 1] : [comment.loc.start.line]))
    )

    function check(reference) {
      const found = toastCall(reference)
      if (!found || !successStyled(found.call, found.method)) return
      const lines = [found.call.loc.start.line, found.call.callee.loc.end.line]
      if (lines.some((line) => allowedLines.has(line))) return
      context.report({ node: found.call, messageId: "successToast" })
    }

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type" || !TOAST_SOURCE.test(node.source.value)) return
        for (const specifier of node.specifiers) {
          if (specifier.importKind === "type") continue
          const namespace = specifier.type === "ImportNamespaceSpecifier"
          if (!namespace && (specifier.type !== "ImportSpecifier" || importedName(specifier) !== "toast")) continue
          for (const variable of sourceCode.getDeclaredVariables(specifier)) {
            for (const { identifier } of variable.references) {
              if (!namespace) {
                check(identifier)
                continue
              }
              const access = identifier.parent
              if (
                access?.type === "MemberExpression" &&
                access.object === identifier &&
                staticPropertyName(access) === "toast"
              ) {
                check(access)
              }
            }
          }
        }
      },
    }
  },
}
