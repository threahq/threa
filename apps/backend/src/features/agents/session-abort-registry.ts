import { logger } from "../../lib/logger"

export interface SessionAbortContext {
  workspaceId: string
  streamId: string
}

interface RegistryEntry {
  controller: AbortController
  context: SessionAbortContext
}

export class SessionAbortRegistry {
  private readonly entries = new Map<string, RegistryEntry>()

  register(sessionId: string, context: SessionAbortContext): AbortController {
    const existing = this.entries.get(sessionId)
    if (existing && !existing.controller.signal.aborted) {
      return existing.controller
    }

    const controller = new AbortController()
    this.entries.set(sessionId, { controller, context })
    return controller
  }

  get(sessionId: string): AbortController | undefined {
    return this.entries.get(sessionId)?.controller
  }

  abort(sessionId: string, reason?: string): boolean {
    const entry = this.entries.get(sessionId)
    if (!entry) return false
    if (entry.controller.signal.aborted) return true
    try {
      entry.controller.abort(reason ?? "user_abort")
    } catch (err) {
      logger.warn({ err, sessionId }, "SessionAbortRegistry.abort threw")
      return false
    }
    return true
  }

  unregister(sessionId: string): void {
    this.entries.delete(sessionId)
  }
}
