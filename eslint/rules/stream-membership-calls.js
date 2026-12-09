import { importedName, staticPropertyName } from "../lib/ast.js"

const PARTICIPATION_METHODS = new Set(["list", "listPaginated", "insert", "insertMany"])
const STREAM_SERVICE = /[sS]treamService$/

function isStreamService(node) {
  if (node.type === "Identifier") return STREAM_SERVICE.test(node.name)
  return node.type === "MemberExpression" && STREAM_SERVICE.test(staticPropertyName(node) ?? "")
}

const ESCAPE =
  "When membership itself is the point (author type, a write gate stricter than access), write `// eslint-disable-next-line threa/stream-membership-calls -- membership, not access: <why>`."

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Features outside streams call StreamMemberRepository only for participation and never gate on StreamService.participatesViaRoot (INV-62)",
    },
    schema: [],
    messages: {
      repositoryCall: `\`StreamMemberRepository.{{method}}\` answers "is there a membership row", which is not access (INV-62): a thread's readers are its root's, and public or guest-public roots are readable without a row. Outside features/streams, use it only to list or insert participants (list, listPaginated, insert, insertMany); gate reads on \`checkStreamAccess\` or \`listAccessibleStreamIds\`. ${ESCAPE}`,
      participationGate: `\`participatesViaRoot\` checks membership of the stream or its root, which is not access (INV-62): public and guest-public roots are readable without a row. Gate on \`checkStreamAccess\`. ${ESCAPE}`,
    },
  },
  create(context) {
    const repositoryNames = new Set(["StreamMemberRepository"])
    return {
      ImportSpecifier(node) {
        if (importedName(node) === "StreamMemberRepository") repositoryNames.add(node.local.name)
      },
      MemberExpression(node) {
        const method = staticPropertyName(node)
        if (!method) return
        const onRepository = node.object.type === "Identifier" && repositoryNames.has(node.object.name)
        if (onRepository && !PARTICIPATION_METHODS.has(method)) {
          context.report({ node, messageId: "repositoryCall", data: { method } })
        } else if (method === "participatesViaRoot" && isStreamService(node.object)) {
          context.report({ node, messageId: "participationGate" })
        }
      },
    }
  },
}
