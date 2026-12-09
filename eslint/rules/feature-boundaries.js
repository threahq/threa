import path from "node:path"
import { staticPropertyName } from "../lib/ast.js"

const BARREL_REMAINDERS = new Set(["", "index"])

function staticString(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

function importTypeSource(node) {
  const argument = node.source ?? node.argument
  return staticString(argument?.type === "TSLiteralType" ? argument.literal : argument)
}

function locate(filename) {
  const file = filename.replaceAll("\\", "/")
  const absolute = file.startsWith("/") ? file : `/${file}`
  const index = absolute.lastIndexOf("/src/")
  if (index === -1) return null
  return { srcRoot: absolute.slice(0, index + "/src".length), relative: absolute.slice(index + "/src/".length) }
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Features reach other features only through their barrel, and lib/ never reaches features/ (INV-51, INV-52)",
    },
    schema: [
      {
        type: "object",
        properties: { exemptions: { type: "object", additionalProperties: { type: "string", minLength: 1 } } },
        additionalProperties: false,
      },
    ],
    messages: {
      deepImport:
        "Import features/{{ feature }} through its barrel (features/{{ feature }}/index.ts), not '{{ specifier }}' (INV-52). Export what you need from the barrel.",
      libImport:
        "lib/ is infrastructure and must not reach features/ (INV-51): '{{ specifier }}'. Move the shared code into lib/ or invert the dependency.",
    },
  },
  create(context) {
    const location = locate(context.filename)
    if (!location) return {}
    const { srcRoot, relative } = location
    const exemptions = context.options[0]?.exemptions ?? {}
    const sourceParts = relative.split("/")
    const sourceFeature = sourceParts[0] === "features" ? sourceParts[1] : null
    const libBanned = sourceParts[0] === "lib" && !Object.hasOwn(exemptions, relative)
    const featuresRoot = `${srcRoot}/features/`

    function check(node, specifier) {
      if (!specifier?.startsWith(".")) return
      const target = path.posix.join(path.posix.dirname(`${srcRoot}/${relative}`), specifier)
      if (!target.startsWith(featuresRoot)) return
      const [feature, ...rest] = target.slice(featuresRoot.length).split("/")
      if (feature === sourceFeature) return
      if (libBanned) {
        context.report({ node, messageId: "libImport", data: { specifier } })
        return
      }
      if (!BARREL_REMAINDERS.has(rest.join("/"))) {
        context.report({ node, messageId: "deepImport", data: { feature, specifier } })
      }
    }

    function checkSource(node) {
      if (node.source) check(node.source, staticString(node.source))
    }

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression(node) {
        check(node.source, staticString(node.source))
      },
      TSImportType(node) {
        check(node, importTypeSource(node))
      },
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== "MemberExpression" || callee.object.name !== "mock") return
        if (staticPropertyName(callee) !== "module") return
        check(node.arguments[0], staticString(node.arguments[0]))
      },
    }
  },
}
