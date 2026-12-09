import type { Pool, PoolClient } from "pg"
import type { Querier } from "../../db"
import { logger as baseLogger } from "../../lib/logger"

const logger = baseLogger.child({ name: "enclave-claim-nudge" })

export const ENCLAVE_INVOCATION_CHANNEL = "enclave_invocation_available"

export async function notifyEnclaveInvocationAvailable(db: Querier): Promise<void> {
  await db.query(`NOTIFY ${ENCLAVE_INVOCATION_CHANNEL}`)
}

export interface EnclaveClaimWaiter {
  waitForInvocation(opts: { timeoutMs: number; signal?: AbortSignal }): Promise<boolean>
}

export class EnclaveClaimNudge implements EnclaveClaimWaiter {
  private readonly listenPool: Pool
  private readonly keepaliveMs: number
  private client: PoolClient | null = null
  private running = false
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private readonly waiters = new Set<(live: boolean) => void>()

  constructor(deps: { listenPool: Pool; keepaliveMs?: number }) {
    this.listenPool = deps.listenPool
    this.keepaliveMs = deps.keepaliveMs ?? 30_000
  }

  async start(): Promise<void> {
    this.running = true
    await this.setupListener()
  }

  async stop(): Promise<void> {
    this.running = false
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
    this.wakeAll(false)
    if (this.client) {
      try {
        this.client.release()
      } catch {}
      this.client = null
    }
  }

  waitForInvocation({ timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal }): Promise<boolean> {
    if (!this.running) return Promise.resolve(false)
    if (timeoutMs <= 0 || signal?.aborted) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const settle = (live: boolean) => {
        if (settled) return
        settled = true
        this.waiters.delete(settle)
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        resolve(live)
      }
      const onAbort = () => settle(true)
      const timer = setTimeout(() => settle(true), timeoutMs)
      this.waiters.add(settle)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  private wakeAll(live: boolean): void {
    if (this.waiters.size === 0) return
    const pending = [...this.waiters]
    this.waiters.clear()
    for (const settle of pending) settle(live)
  }

  private async setupListener(): Promise<void> {
    try {
      this.client = await this.listenPool.connect()
      this.client.on("notification", () => this.wakeAll(true))
      this.client.on("error", (err: Error) => {
        if (!this.running) return
        logger.error({ err }, "Enclave claim nudge LISTEN error; reconnecting")
        this.reconnect()
      })
      await this.client.query(`LISTEN ${ENCLAVE_INVOCATION_CHANNEL}`)
      this.startKeepalive()
      logger.debug("Enclave claim nudge LISTEN established")
    } catch (err) {
      logger.error({ err }, "Enclave claim nudge failed to LISTEN")
      this.scheduleReconnect()
    }
  }

  private startKeepalive(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer)
    this.keepaliveTimer = setInterval(async () => {
      if (!this.client || !this.running) return
      try {
        await this.client.query("SELECT 1")
      } catch (err) {
        logger.debug({ err }, "Enclave claim nudge keepalive failed")
      }
    }, this.keepaliveMs)
  }

  private reconnect(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
    if (this.client) {
      try {
        this.client.release()
      } catch {}
      this.client = null
    }
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (!this.running) return
    setTimeout(() => {
      if (this.running) void this.setupListener()
    }, 1000)
  }
}
