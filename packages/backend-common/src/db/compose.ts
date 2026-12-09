import type { QueryConfig } from "pg"

type SqlFragment = { text: string; values: unknown[] }

function isQueryConfig(value: unknown): value is SqlFragment {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { text?: unknown }).text === "string" &&
    Array.isArray((value as { values?: unknown }).values)
  )
}

export function composeSql(texts: TemplateStringsArray, ...values: unknown[]): QueryConfig {
  let text = ""
  const outValues: unknown[] = []

  for (let i = 0; i < texts.length; i++) {
    text += texts[i]
    if (i >= values.length) continue

    const value = values[i]
    if (isQueryConfig(value)) {
      const offset = outValues.length
      text += value.text.replace(/\$(\d+)/g, (_match, n: string) => `$${Number(n) + offset}`)
      outValues.push(...value.values)
    } else {
      outValues.push(value)
      text += `$${outValues.length}`
    }
  }

  return { text, values: outValues }
}
