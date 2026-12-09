import type { CommandArgumentInfo } from "@threahq/types"
import { logger } from "../../lib/logger"

export interface CommandContext {
  commandId: string
  commandName: string
  workspaceId: string
  streamId: string
  userId: string
  args: string
}

export interface CommandResult {
  success: boolean
  error?: string
  result?: unknown
}

export interface Command {
  name: string
  description: string
  args?: CommandArgumentInfo[]
  execute(ctx: CommandContext): Promise<CommandResult>
}

export class CommandRegistry {
  private commands = new Map<string, Command>()

  register(command: Command): void {
    const name = command.name.toLowerCase()

    if (this.commands.has(name)) {
      throw new Error(`Command already registered: ${name}`)
    }

    this.commands.set(name, command)
    logger.info({ command: name }, "Command registered")
  }

  get(name: string): Command | undefined {
    return this.commands.get(name.toLowerCase())
  }

  has(name: string): boolean {
    return this.commands.has(name.toLowerCase())
  }

  getCommandNames(): string[] {
    return Array.from(this.commands.keys())
  }
}

export { parseCommand } from "./parser"
