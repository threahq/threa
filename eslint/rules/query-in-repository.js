import { staticPropertyName, unwrapTsExpression } from "../lib/ast.js"
import { ADVISORY_XACT_LOCK, transactionControlStatement } from "../lib/sql.js"

const REPOSITORY_FILE = /(?:^|[/.-])repository\.ts$/
const BACKFILL_FILE = /(?:^|[/-])backfill\.ts$/
const SQL_INFRASTRUCTURE = [
  /\/src\/db\//,
  /(?:^|\/)packages\/record\/src\//,
  /(?:^|\/)packages\/backend-common\/src\/(?:db|queue|outbox|backfill|partition)\//,
]

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Only repository modules and the db, queue and outbox infrastructure execute SQL (INV-5)",
    },
    schema: [
      {
        type: "object",
        properties: {
          owners: {
            type: "object",
            additionalProperties: { type: "string", minLength: 1 },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      query:
        "Only repositories run SQL (INV-5): move this statement into a *-repository.ts method (a FOR UPDATE read becomes lockForUpdate, a lock becomes a lock* method) and call it from here. Services may build Sql fragments, never execute them.",
    },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/")
    const owners = Object.keys(context.options[0]?.owners ?? {})
    if (
      REPOSITORY_FILE.test(filename) ||
      BACKFILL_FILE.test(filename) ||
      SQL_INFRASTRUCTURE.some((pattern) => pattern.test(filename)) ||
      owners.some((owner) => filename.endsWith(owner))
    ) {
      return {}
    }
    return {
      CallExpression(node) {
        const callee = unwrapTsExpression(node.callee)
        if (callee?.type !== "MemberExpression" || staticPropertyName(callee) !== "query") return
        if (node.arguments.length === 0) return
        if (transactionControlStatement(context.sourceCode, node.arguments[0])) return
        if (ADVISORY_XACT_LOCK.test(context.sourceCode.getText(node.arguments[0]))) return
        context.report({ node, messageId: "query" })
      },
    }
  },
}
