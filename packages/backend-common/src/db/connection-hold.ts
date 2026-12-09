import { AsyncLocalStorage } from "node:async_hooks"
import { logger } from "../logger"
import type { AnalyticsReporter } from "../posthog/reporter"

interface ConnectionHold {
  held: boolean
}

const connectionHold = new AsyncLocalStorage<ConnectionHold>()

export class HeldConnectionError extends Error {
  readonly operation: string

  constructor(operation: string) {
    super(
      `${operation} ran while holding a pooled database connection (INV-41): read inside withClient or withTransaction, call out after it returns, then write in a fresh transaction`
    )
    this.name = "HeldConnectionError"
    this.operation = operation
  }
}

export async function holdingConnection<T>(callback: () => Promise<T>): Promise<T> {
  const hold: ConnectionHold = { held: true }
  return connectionHold.run(hold, async () => {
    try {
      return await callback()
    } finally {
      hold.held = false
    }
  })
}

export function assertNoHeldConnection(operation: string, reporter?: AnalyticsReporter): void {
  if (!connectionHold.getStore()?.held) return
  const error = new HeldConnectionError(operation)
  if (process.env.NODE_ENV !== "production") throw error
  logger.error({ err: error, operation }, "Slow call made while holding a pooled database connection")
  reporter?.captureEvent({
    distinctId: "service:held_connection",
    event: "held_connection_violation",
    properties: { operation, $process_person_profile: false },
  })
}
