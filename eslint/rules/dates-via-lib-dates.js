import { isIdentifierNamed, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const INTL_FORMATTERS = new Set(["DateTimeFormat", "RelativeTimeFormat"])
const DATE_ONLY_METHODS = new Set(["toLocaleDateString", "toLocaleTimeString"])
const DATE_LIKE_NAME = /date|time|At$/i

function isDateFnsSource(source) {
  return typeof source?.value === "string" && (source.value === "date-fns" || source.value.startsWith("date-fns/"))
}

function isIntlFormatter(node) {
  if (node?.type !== "NewExpression" && node?.type !== "CallExpression") return false
  const callee = unwrapTsExpression(node.callee)
  return (
    callee?.type === "MemberExpression" &&
    isIdentifierNamed(callee.object, "Intl") &&
    INTL_FORMATTERS.has(staticPropertyName(callee))
  )
}

function receiverName(node) {
  const receiver = unwrapTsExpression(node)
  if (receiver?.type === "Identifier") return receiver.name
  if (receiver?.type === "MemberExpression") return staticPropertyName(receiver)
  return null
}

function isDateReceiver(node) {
  const receiver = unwrapTsExpression(node)
  if (receiver?.type === "NewExpression" && isIdentifierNamed(receiver.callee, "Date")) return true
  const name = receiverName(receiver)
  return typeof name === "string" && DATE_LIKE_NAME.test(name)
}

function isTimezoneProbe(formatter) {
  const resolved = formatter.parent
  if (resolved?.type !== "MemberExpression" || resolved.object !== formatter) return false
  if (staticPropertyName(resolved) !== "resolvedOptions") return false
  const call = resolved.parent
  if (call?.type !== "CallExpression" || call.callee !== resolved) return false
  const access = call.parent
  return access?.type === "MemberExpression" && access.object === call && staticPropertyName(access) === "timeZone"
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Frontend dates are formatted, and the device timezone read, only through apps/frontend/src/lib/dates.ts (INV-42)",
    },
    schema: [],
    messages: {
      format:
        "Format dates through apps/frontend/src/lib/dates.ts (INV-42), which renders device-local time and honours the user's date and time format. Add a helper there instead of formatting here.",
      deviceTimezone:
        "Read the device timezone with deviceTimezone() from @/lib/dates (INV-42), the one owner of the probe.",
    },
  },
  create(context) {
    function checkSource(node) {
      if (isDateFnsSource(node.source)) context.report({ node, messageId: "format" })
    }

    function checkFormatter(node) {
      if (!isIntlFormatter(node)) return
      const timezoneProbe = node.arguments.length === 0 && isTimezoneProbe(node)
      context.report({ node, messageId: timezoneProbe ? "deviceTimezone" : "format" })
    }

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,
      NewExpression: checkFormatter,
      CallExpression(node) {
        checkFormatter(node)
        const callee = unwrapTsExpression(node.callee)
        if (callee?.type !== "MemberExpression") return
        const method = staticPropertyName(callee)
        if (DATE_ONLY_METHODS.has(method) || (method === "toLocaleString" && isDateReceiver(callee.object))) {
          context.report({ node, messageId: "format" })
        }
      },
    }
  },
}
