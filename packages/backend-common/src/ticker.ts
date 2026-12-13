import { withSystemScope } from "./db/db-scope"
import { logger } from "./logger"

export interface TickerConfig {
  name: string
  intervalMs: number
  maxConcurrency: number
}

export class Ticker {
  private readonly config: TickerConfig
  private timer: Timer | null = null
  private inFlightCount = 0
  private readonly inFlightPromises = new Set<Promise<void>>()

  constructor(config: TickerConfig) {
    this.config = config
  }

  start(callback: () => Promise<void>): void {
    if (this.timer) {
      throw new Error(`Ticker ${this.config.name} already started`)
    }

    this.timer = setInterval(() => {
      if (this.inFlightCount >= this.config.maxConcurrency) {
        return
      }

      this.inFlightCount++

      const promise = withSystemScope(callback)
        .catch((err) => {
          logger.error({ tickerName: this.config.name, err }, "Ticker callback error")
        })
        .finally(() => {
          this.inFlightCount--
          this.inFlightPromises.delete(promise)
        })

      this.inFlightPromises.add(promise)
    }, this.config.intervalMs)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async drain(): Promise<void> {
    if (this.inFlightPromises.size === 0) {
      return
    }

    await Promise.all(Array.from(this.inFlightPromises))
  }

  getInFlightCount(): number {
    return this.inFlightCount
  }

  isRunning(): boolean {
    return this.timer !== null
  }
}
