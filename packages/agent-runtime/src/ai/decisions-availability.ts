import { logger } from "../logger"
import { DecisionsRequestError } from "./decisions"

export class DecisionsAvailability {
  private downUntil = 0

  constructor(private readonly cooldownMs = 60_000) {}

  get isAvailable(): boolean {
    return Date.now() >= this.downUntil
  }

  recordFailure(error: unknown): void {
    if (error instanceof DecisionsRequestError && error.refusedContent) return
    const wasAvailable = this.isAvailable
    this.downUntil = Date.now() + this.cooldownMs
    if (wasAvailable) {
      logger.warn({ cooldownMs: this.cooldownMs }, "Decisions endpoint failed; holding callers on the inference path")
    }
  }
}
