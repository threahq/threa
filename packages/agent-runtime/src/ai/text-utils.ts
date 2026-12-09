function snakeToCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
}

export interface SemanticFieldMapping {
  field: string
  transform?: (v: unknown) => unknown
}

export interface JsonRepairOptions {
  fieldMappings?: Record<string, SemanticFieldMapping>
  addDefaults?: (obj: Record<string, unknown>) => Record<string, unknown>
}

function normalizeObject(obj: unknown, fieldMappings?: Record<string, SemanticFieldMapping>): unknown {
  if (Array.isArray(obj)) {
    return obj.map((item) => normalizeObject(item, fieldMappings))
  }
  if (obj !== null && typeof obj === "object") {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      const mapping = fieldMappings?.[key]
      if (mapping) {
        const transformedValue = mapping.transform ? mapping.transform(value) : value
        result[mapping.field] = normalizeObject(transformedValue, fieldMappings)
      } else {
        result[snakeToCamel(key)] = normalizeObject(value, fieldMappings)
      }
    }
    return result
  }
  return obj
}

function extractJsonObject(text: string): string {
  const firstBrace = text.indexOf("{")
  if (firstBrace === -1) return text

  let pos = firstBrace
  while (pos < text.length) {
    const candidate = text.slice(pos)

    if (candidate.startsWith("{{") || candidate.startsWith("{ {")) {
      pos = text.indexOf("{", pos + 1)
      if (pos === -1) break
      continue
    }

    let depth = 0
    let inString = false
    let escape = false
    let end = -1

    for (let i = 0; i < candidate.length; i++) {
      const char = candidate[i]

      if (escape) {
        escape = false
        continue
      }

      if (char === "\\") {
        escape = true
        continue
      }

      if (char === '"') {
        inString = !inString
        continue
      }

      if (inString) continue

      if (char === "{") depth++
      if (char === "}") {
        depth--
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }

    if (end > 0) {
      const extracted = candidate.slice(0, end)
      try {
        JSON.parse(extracted)
        return extracted
      } catch {}
    }

    const nextBrace = text.indexOf("{", pos + 1)
    if (nextBrace === -1) break
    pos = nextBrace
  }

  return text
}

export function createJsonRepair(options: JsonRepairOptions = {}) {
  const { fieldMappings, addDefaults } = options

  return async ({ text }: { text: string }): Promise<string> => {
    let cleaned = text
      .replace(/^\s*```(?:json)?\s*\n?/i, "")
      .replace(/\n?```\s*$/i, "")
      .trim()

    cleaned = extractJsonObject(cleaned)

    try {
      const parsed = JSON.parse(cleaned)
      const normalized = normalizeObject(parsed, fieldMappings) as Record<string, unknown>
      const withDefaults = addDefaults ? addDefaults(normalized) : normalized
      return JSON.stringify(withDefaults)
    } catch {
      return cleaned
    }
  }
}

export async function stripMarkdownFences({ text }: { text: string }): Promise<string> {
  return createJsonRepair()({ text })
}
