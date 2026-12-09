const CONTAINERS = new Set(["Array", "ReadonlyArray", "Set", "ReadonlySet"])

function containerElement(typeNode) {
  if (typeNode.type !== "TSTypeReference" || typeNode.typeName.type !== "Identifier") return null
  if (!CONTAINERS.has(typeNode.typeName.name)) return null
  const params = (typeNode.typeArguments ?? typeNode.typeParameters)?.params ?? []
  return params.length === 1 ? params[0] : null
}

function innerType(typeNode) {
  if (typeNode.type === "TSArrayType") return innerType(typeNode.elementType)
  if (typeNode.type === "TSTypeOperator" && typeNode.operator === "readonly") return innerType(typeNode.typeAnnotation)
  const element = containerElement(typeNode)
  return element ? innerType(element) : typeNode
}

function isStringLiteralType(typeNode) {
  return typeNode.type === "TSLiteralType" && typeof typeNode.literal.value === "string"
}

function isNullish(typeNode) {
  return typeNode.type === "TSNullKeyword" || typeNode.type === "TSUndefinedKeyword"
}

function unionMembers(typeNode) {
  const inner = innerType(typeNode)
  if (inner.type !== "TSUnionType") return [inner]
  return inner.types.filter((member) => !isNullish(member)).flatMap(unionMembers)
}

function isLiteralUnion(typeNode) {
  const members = unionMembers(typeNode)
  return members.length >= 2 && members.every(isStringLiteralType)
}

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "No type assertion to an inline string-literal union: it copies the set (INV-31) and asserts a value nobody validated (INV-55)",
    },
    schema: [],
    messages: {
      cast: "Don't assert an inline string-literal union. Parse with z.enum(CONSTANT) or narrow with a type guard built from the constant that owns the set (INV-31, INV-55).",
    },
  },
  create(context) {
    const check = (node) => {
      if (isLiteralUnion(node.typeAnnotation)) context.report({ node, messageId: "cast" })
    }
    return { TSAsExpression: check, TSTypeAssertion: check }
  },
}
