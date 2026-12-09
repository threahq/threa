import type { QueryNode, FilterType, FilterNode, TextNode } from "./types"

const FILTER_TYPES: FilterType[] = ["from", "with", "in", "type", "status", "after", "before"]

export function parse(input: string): QueryNode[] {
  let normalized = input.trim()
  if (normalized.startsWith("?")) {
    normalized = normalized.slice(1).trimStart()
  }

  if (!normalized) {
    return []
  }

  const nodes: QueryNode[] = []
  const tokens = tokenize(normalized)

  for (const token of tokens) {
    const node = parseToken(token)
    if (node) {
      nodes.push(node)
    }
  }

  return nodes
}

function tokenize(input: string): string[] {
  const tokens: string[] = []
  let current = ""
  let inQuotes = false

  for (let i = 0; i < input.length; i++) {
    const char = input[i]

    if (char === '"') {
      if (inQuotes) {
        tokens.push(`"${current}"`)
        current = ""
        inQuotes = false
      } else {
        if (current.trim()) {
          tokens.push(...current.trim().split(/\s+/))
        }
        current = ""
        inQuotes = true
      }
    } else if (char === " " && !inQuotes) {
      if (current.trim()) {
        tokens.push(current.trim())
      }
      current = ""
    } else {
      current += char
    }
  }

  if (current.trim()) {
    if (inQuotes) {
      tokens.push(...current.trim().split(/\s+/))
    } else {
      tokens.push(current.trim())
    }
  }

  return tokens
}

function parseToken(token: string): QueryNode | null {
  if (!token) {
    return null
  }

  if (token.startsWith('"') && token.endsWith('"')) {
    const text = token.slice(1, -1)
    return { type: "text", text, isQuoted: true } as TextNode
  }

  for (const filterType of FILTER_TYPES) {
    const prefix = `${filterType}:`
    if (token.startsWith(prefix)) {
      const value = token.slice(prefix.length)
      if (value) {
        return { type: "filter", filterType, value } as FilterNode
      }
    }
  }

  if (token.startsWith("is:")) {
    const value = token.slice(3)
    if (value) {
      return { type: "filter", filterType: "type", value } as FilterNode
    }
  }

  return { type: "text", text: token } as TextNode
}
