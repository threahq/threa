const API_MODULE = /^(@\/|(\.\.\/)+)api(\/|$)/
const SERVER_CALL =
  /^(api|(fetch|post|request|send|search|record)[A-Z]\w*|(get|update|archive|unarchive|delete)Memo)$|Api$/

function specifierName(specifier) {
  if (specifier.type === "ImportDefaultSpecifier") return "default"
  return specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Component files never call the server directly; a hook owns the call and its cache writes (INV-15, INV-71).",
    },
    schema: [],
    messages: {
      serverCall:
        "INV-15: '{{name}}' calls the server from a component. Move the call into a hook (hooks/ or a colocated use-*.ts) that owns the cache write, and give the component the capability.",
    },
  },
  create(context) {
    function report(node, name) {
      context.report({ node, messageId: "serverCall", data: { name } })
    }

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type" || !API_MODULE.test(node.source.value)) return
        for (const specifier of node.specifiers) {
          if (specifier.importKind === "type") continue
          const namespace = specifier.type === "ImportNamespaceSpecifier"
          if (!namespace && !SERVER_CALL.test(specifierName(specifier))) continue
          for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
            for (const { identifier } of variable.references) {
              if (!namespace) {
                report(identifier, identifier.name)
                continue
              }
              const access = identifier.parent
              if (access?.type !== "MemberExpression" || access.object !== identifier || access.computed) continue
              if (SERVER_CALL.test(access.property.name)) report(access, `${identifier.name}.${access.property.name}`)
            }
          }
        }
      },
    }
  },
}
