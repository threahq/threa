import type { Socket } from "socket.io"
import { logger } from "../../lib/logger"

export interface BotSocketKey {
  workspaceId: string
  botId: string
  instanceId: string
}

export interface BotSocketRegistryOptions {
  graceMs?: number
  onInstanceOffline?: (key: BotSocketKey, disconnectedAt: Date) => void | Promise<void>
}

export class BotSocketRegistry {
  private byInstance = new Map<string, Set<Socket>>()
  private graceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private graceMs: number
  private onInstanceOffline?: (key: BotSocketKey, disconnectedAt: Date) => void | Promise<void>

  constructor(options: BotSocketRegistryOptions = {}) {
    this.graceMs = options.graceMs ?? 30_000
    this.onInstanceOffline = options.onInstanceOffline
  }

  private keyOf(k: BotSocketKey): string {
    return `${k.workspaceId}|${k.botId}|${k.instanceId}`
  }

  register(key: BotSocketKey, socket: Socket): void {
    const k = this.keyOf(key)
    const pending = this.graceTimers.get(k)
    if (pending) {
      clearTimeout(pending)
      this.graceTimers.delete(k)
    }
    let sockets = this.byInstance.get(k)
    if (!sockets) {
      sockets = new Set()
      this.byInstance.set(k, sockets)
    }
    sockets.add(socket)
  }

  unregister(key: BotSocketKey, socket: Socket): void {
    const k = this.keyOf(key)
    const sockets = this.byInstance.get(k)
    if (!sockets) return
    sockets.delete(socket)
    if (sockets.size === 0) {
      this.byInstance.delete(k)
      if (this.onInstanceOffline) this.scheduleOffline(key)
    }
  }

  private scheduleOffline(key: BotSocketKey): void {
    const k = this.keyOf(key)
    const existing = this.graceTimers.get(k)
    if (existing) clearTimeout(existing)
    const disconnectedAt = new Date()
    const timer = setTimeout(() => {
      this.graceTimers.delete(k)
      if (this.byInstance.has(k)) return
      Promise.resolve()
        .then(() => this.onInstanceOffline?.(key, disconnectedAt))
        .catch((err: unknown) => {
          logger.error({ err, ...key }, "bot-socket-registry: onInstanceOffline callback failed")
        })
    }, this.graceMs)
    if (typeof timer.unref === "function") timer.unref()
    this.graceTimers.set(k, timer)
  }

  getSockets(key: BotSocketKey): Socket[] {
    const sockets = this.byInstance.get(this.keyOf(key))
    return sockets ? Array.from(sockets) : []
  }

  disconnectInstance(key: BotSocketKey): number {
    const sockets = this.getSockets(key)
    for (const socket of sockets) {
      socket.disconnect(true)
    }
    return sockets.length
  }

  size(): number {
    let count = 0
    for (const sockets of this.byInstance.values()) count += sockets.size
    return count
  }

  dispose(): void {
    for (const timer of this.graceTimers.values()) clearTimeout(timer)
    this.graceTimers.clear()
  }
}
