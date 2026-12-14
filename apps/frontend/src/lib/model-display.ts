const ACRONYMS: Record<string, string> = { gpt: "GPT", ai: "AI", subq: "SubQ" }

const HYPHENATED = new Set(["GPT"])

function capitalize(token: string): string {
  const acronym = ACRONYMS[token]
  if (acronym) return acronym
  return token.charAt(0).toUpperCase() + token.slice(1)
}

export function modelDisplayName(modelId: string): string {
  const slug = (modelId.split(":").pop() ?? modelId).split("/").pop() ?? modelId
  const tokens = slug.split("-").filter(Boolean).map(capitalize)
  if (tokens.length === 0) return modelId
  return tokens.reduce((name, token, index) => {
    if (index === 0) return token
    return HYPHENATED.has(tokens[index - 1]) ? `${name}-${token}` : `${name} ${token}`
  }, "")
}
