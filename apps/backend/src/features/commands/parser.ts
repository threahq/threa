export interface ParsedCommand {
  name: string
  args: string
}

export function parseCommand(content: string): ParsedCommand | null {
  const trimmed = content.trimStart()

  if (!trimmed.startsWith("/")) {
    return null
  }

  const match = trimmed.match(/^\/([\w-]+)(?:\s+(.*))?$/s)

  if (!match) {
    return null
  }

  const [, name, args = ""] = match

  return {
    name: name.toLowerCase(),
    args: args.trim(),
  }
}
