const BRANDED_TYPE = "DecryptMessageOpts"

function referencedName(typeNode) {
  if (typeNode?.type !== "TSTypeReference") return null
  const name = typeNode.typeName
  if (name.type === "Identifier") return name.name
  if (name.type === "TSQualifiedName") return name.right.name
  return null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Only resolveDecryptContext mints DecryptMessageOpts; a type assertion forges the session and hydration gate",
    },
    schema: [],
    messages: {
      forged:
        "Don't assert DecryptMessageOpts: take ctx.opts from resolveDecryptContext (lib/crypto/decrypt-context.ts), which only hands them out for an unlocked session and a hydrated stream row. Tests use decryptOpts from @/test/decrypt-opts.",
    },
  },
  create(context) {
    const check = (node) => {
      if (referencedName(node.typeAnnotation) === BRANDED_TYPE) context.report({ node, messageId: "forged" })
    }
    return { TSAsExpression: check, TSTypeAssertion: check }
  },
}
