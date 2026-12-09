import { importAliases, staticPropertyName, unwrapTsExpression } from "../lib/ast.js"

const HANDLER_FILE = /(?:^|[/-])handlers\.ts$/
const HANDLER_FACTORY = /^create\w*Handlers$/
const REPOSITORY = /Repository$/
const CONNECTION_OPENERS = new Set(["withTransaction", "withClient"])

function declaredNames(declaration) {
  if (declaration?.type === "FunctionDeclaration") return declaration.id ? [declaration.id.name] : []
  if (declaration?.type === "VariableDeclaration") {
    return declaration.declarations.flatMap((declarator) =>
      declarator.id.type === "Identifier" ? [declarator.id.name] : []
    )
  }
  return []
}

function exportedNames(statement) {
  return statement.specifiers.map((specifier) =>
    specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
  )
}

function exportsHandlerFactory(program) {
  return program.body.some(
    (statement) =>
      statement.type === "ExportNamedDeclaration" &&
      [...declaredNames(statement.declaration), ...exportedNames(statement)].some((name) => HANDLER_FACTORY.test(name))
  )
}

function receiverName(object, aliases) {
  const node = unwrapTsExpression(object)
  if (node?.type === "Identifier") return aliases.get(node.name) ?? node.name
  if (node?.type === "MemberExpression") return staticPropertyName(node)
  return null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "HTTP and socket handler modules call services only, never repositories, transactions or SQL (INV-34)",
    },
    schema: [],
    messages: {
      repository:
        "Handlers call services (INV-34): move {{receiver}}.{{method}} into a service method, so every transport (REST, the bot socket, internal callers) shares one copy of the logic.",
      connection:
        "Handlers call services (INV-34): the service owns {{opener}}. Move the transaction and the work inside it into a service method.",
      query:
        "Handlers never run SQL (INV-5, INV-34): put the statement in a repository and call it from a service method.",
    },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/")
    let aliases = new Map()
    let active = false
    return {
      Program(program) {
        active = HANDLER_FILE.test(filename) || exportsHandlerFactory(program)
        aliases = importAliases(program)
      },
      CallExpression(node) {
        if (!active) return
        const callee = unwrapTsExpression(node.callee)
        if (callee?.type === "Identifier") {
          const opener = aliases.get(callee.name)
          if (CONNECTION_OPENERS.has(opener)) context.report({ node, messageId: "connection", data: { opener } })
          return
        }
        if (callee?.type !== "MemberExpression") return
        const method = staticPropertyName(callee)
        if (method === "query") {
          context.report({ node, messageId: "query" })
          return
        }
        const receiver = receiverName(callee.object, aliases)
        if (method && receiver && REPOSITORY.test(receiver)) {
          context.report({ node, messageId: "repository", data: { receiver, method } })
        }
      },
    }
  },
}
