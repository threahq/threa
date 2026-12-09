import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { CommandArgumentInfo, CommandInfo } from "@threahq/types"

export interface CommandArgNames {
  flags: ReadonlyMap<string, ReadonlySet<string>>
  values: ReadonlySet<string>
}

interface CommandListContextValue {
  isKnownCommand: (name: string) => boolean
  commandArgs: (name: string) => CommandArgNames
}

const CommandListContext = createContext<CommandListContextValue | null>(null)

export const NO_ARGS: CommandArgNames = { flags: new Map(), values: new Set() }

interface CommandListProviderProps {
  commands: readonly CommandInfo[]
  children: ReactNode
}

export function argNames(args: readonly CommandArgumentInfo[] | undefined): CommandArgNames {
  const flags = new Map<string, Set<string>>()
  const values = new Set<string>()
  const collect = (list: readonly CommandArgumentInfo[] | undefined) => {
    for (const arg of list ?? []) {
      const isFlag = arg.name.startsWith("/")
      const key = arg.name.slice(1).toLowerCase()
      let taken = isFlag ? flags.get(key) : undefined
      if (isFlag && !taken) {
        taken = new Set<string>()
        flags.set(key, taken)
      }
      for (const suggestion of arg.suggestions ?? []) {
        ;(taken ?? values).add(suggestion.value.toLowerCase())
        collect(suggestion.args)
      }
    }
  }
  collect(args)
  return { flags, values }
}

export function CommandListProvider({ commands, children }: CommandListProviderProps) {
  const listed = JSON.stringify(commands.map((command) => [command.name, command.args ?? null]))
  const value = useMemo<CommandListContextValue>(() => {
    const byName = new Map(
      (JSON.parse(listed) as [string, CommandArgumentInfo[] | null][]).map(([name, args]) => [name.toLowerCase(), args])
    )
    const argsByName = new Map<string, CommandArgNames>()
    return {
      isKnownCommand: (name) => byName.has(name.toLowerCase()),
      commandArgs: (name) => {
        const key = name.toLowerCase()
        const cached = argsByName.get(key)
        if (cached) return cached
        if (!byName.has(key)) return NO_ARGS
        const names = argNames(byName.get(key) ?? undefined)
        argsByName.set(key, names)
        return names
      },
    }
  }, [listed])

  return <CommandListContext.Provider value={value}>{children}</CommandListContext.Provider>
}

export function useIsKnownCommand(): (name: string) => boolean {
  const context = useContext(CommandListContext)
  return context?.isKnownCommand ?? (() => false)
}

export function useCommandArgs(): (name: string) => CommandArgNames {
  const context = useContext(CommandListContext)
  return context?.commandArgs ?? (() => NO_ARGS)
}
