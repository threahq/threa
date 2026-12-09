import type { CommandArgNames } from "./command-list-context"

export const COMMAND_TOKEN = /\/([\w-]+)(?:(\s+)([^\s/]\S*))?(?=\s|$)/.source

export interface CommandArgSpan {
  from: number
  to: number
  name: string
  value?: string
}

export function scanCommandArgs(text: string, args: CommandArgNames): CommandArgSpan[] {
  if (args.flags.size === 0) return []
  const spans: CommandArgSpan[] = []
  const pattern = new RegExp(`(^|\\s)${COMMAND_TOKEN}`, "g")
  let match
  while ((match = pattern.exec(text)) !== null) {
    const [whole, space, name, , taken] = match
    const advertised = args.flags.get(name.toLowerCase())
    if (!advertised) continue
    const value = taken && advertised.has(taken.toLowerCase()) ? taken : undefined
    const from = match.index + space.length
    spans.push({
      from,
      to: from + (value ? whole.length - space.length : name.length + 1),
      name,
      ...(value ? { value } : {}),
    })
  }
  return spans
}

export function leadingValueSpan(text: string, args: CommandArgNames): { from: number; to: number } | null {
  const match = text.match(/^(\s*)(\S+)/)
  if (!match) return null
  const [, space, word] = match
  if (!args.values.has(word.toLowerCase())) return null
  return { from: space.length, to: space.length + word.length }
}
