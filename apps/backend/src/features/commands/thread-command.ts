import type { Command, CommandResult } from "./registry"

export const THREAD_COMMAND = "thread"

export class ThreadCommand implements Command {
  name = THREAD_COMMAND
  description = "Send a message the linked session answers in a thread"
  args = [{ name: "message", required: true, description: "The message to send" }]

  async execute(): Promise<CommandResult> {
    return { success: true, result: { replyInThread: true } }
  }
}
