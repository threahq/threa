import type { Pool, PoolClient } from "pg"
import type { ConnectCallback } from "@threahq/backend-common"
import { logger } from "../logger"
import { poolConnectionsTotal, poolConnectionsIdle, poolConnectionsWaiting, poolUtilizationPercent } from "./metrics"

export interface PoolStats {
  poolName: string
  totalCount: number
  idleCount: number
  waitingCount: number
  utilizationPercent: number
  timestamp: string
}

interface PoolInternals {
  _clients?: { _connected?: boolean }[]
}

function countConnected(pool: Pool): number | null {
  const clients = (pool as unknown as PoolInternals)._clients
  return clients ? clients.filter((client) => client._connected === true).length : null
}

interface Checkout {
  acquiredAt: number
  site: Error
}

export interface PoolHolder {
  heldMs: number
  query: string | null
  site: string[]
}

interface ClientInternals {
  _activeQuery?: { text?: string } | null
}

const MAX_REPORTED_HOLDERS = 10
const MAX_QUERY_CHARS = 120
const MAX_SITE_FRAMES = 3
const HOLDER_DETAIL_THRESHOLD_PERCENT = 90
const ABSOLUTE_PREFIX_BEFORE_REPO_PATH = /[^\s(]*\/(?=(apps|packages)\/)/

function trackCheckouts(pool: Pool): Map<PoolClient, Checkout> {
  const checkouts = new Map<PoolClient, Checkout>()
  const connect = pool.connect.bind(pool) as (cb?: ConnectCallback) => Promise<PoolClient> | void
  const remember = (client: PoolClient, site: Error) => checkouts.set(client, { acquiredAt: Date.now(), site })

  pool.connect = ((cb?: ConnectCallback) => {
    const site = new Error("pool checkout")
    if (cb) {
      return connect((err, client, done) => {
        if (client) remember(client, site)
        cb(err, client, done)
      })
    }
    return (connect() as Promise<PoolClient>).then((client) => {
      remember(client, site)
      return client
    })
  }) as Pool["connect"]

  pool.on("release", (_err: Error | undefined, client: PoolClient) => checkouts.delete(client))
  pool.on("remove", (client: PoolClient) => checkouts.delete(client))
  return checkouts
}

function callSite(site: Error): string[] {
  return (site.stack ?? "")
    .split("\n")
    .slice(1)
    .map((frame) => frame.trim())
    .filter((frame) => !frame.includes("node_modules") && !frame.includes("observability/pool-monitor."))
    .slice(0, MAX_SITE_FRAMES)
    .map((frame) => frame.replace(ABSOLUTE_PREFIX_BEFORE_REPO_PATH, ""))
}

function describeHolders(checkouts: Map<PoolClient, Checkout>, now: number): PoolHolder[] {
  return Array.from(checkouts)
    .sort(([, a], [, b]) => a.acquiredAt - b.acquiredAt)
    .slice(0, MAX_REPORTED_HOLDERS)
    .map(([client, checkout]) => ({
      heldMs: now - checkout.acquiredAt,
      query: (client as unknown as ClientInternals)._activeQuery?.text?.slice(0, MAX_QUERY_CHARS) ?? null,
      site: callSite(checkout.site),
    }))
}

export interface PoolMonitorOptions {
  logIntervalMs?: number
  logLevel?: "debug" | "info" | "warn"
  warnThreshold?: number
  disableLogging?: boolean
  trackCheckouts?: boolean
}

export class PoolMonitor {
  private pools: Map<string, Pool>
  private intervalId?: NodeJS.Timeout
  private options: Required<PoolMonitorOptions>
  private unconnectedSamples = new Map<string, number>()
  private checkouts = new Map<string, Map<PoolClient, Checkout>>()

  constructor(pools: Record<string, Pool>, options: PoolMonitorOptions = {}) {
    this.pools = new Map(Object.entries(pools))
    if (options.trackCheckouts ?? true) {
      for (const [name, pool] of this.pools) this.checkouts.set(name, trackCheckouts(pool))
    }
    this.options = {
      logIntervalMs: options.logIntervalMs ?? 30000,
      logLevel: options.logLevel ?? "debug",
      warnThreshold: options.warnThreshold ?? 80,
      disableLogging: options.disableLogging ?? false,
      trackCheckouts: options.trackCheckouts ?? true,
    }
  }

  getPoolStats(poolName: string): PoolStats | null {
    const pool = this.pools.get(poolName)
    if (!pool) return null

    return this.collectStats(poolName, pool)
  }

  getAllPoolStats(): PoolStats[] {
    const stats: PoolStats[] = []
    for (const [name, pool] of this.pools) {
      stats.push(this.collectStats(name, pool))
    }
    return stats
  }

  start(): void {
    if (this.intervalId) {
      logger.warn("PoolMonitor already started")
      return
    }

    logger.info(
      {
        pools: Array.from(this.pools.keys()),
        intervalMs: this.options.logIntervalMs,
      },
      "Starting pool monitor"
    )

    this.logAllPoolStats()

    this.intervalId = setInterval(() => {
      this.logAllPoolStats()
    }, this.options.logIntervalMs)
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = undefined
      logger.info("Stopped pool monitor")
    }
  }

  private collectStats(poolName: string, pool: Pool): PoolStats {
    const totalCount = pool.totalCount
    const idleCount = pool.idleCount
    const waitingCount = pool.waitingCount

    const maxSize = (pool.options as { max?: number }).max ?? 10
    const activeCount = totalCount - idleCount
    const utilizationPercent = Math.round((activeCount / maxSize) * 100)

    return {
      poolName,
      totalCount,
      idleCount,
      waitingCount,
      utilizationPercent,
      timestamp: new Date().toISOString(),
    }
  }

  private logAllPoolStats(): void {
    const allStats = this.getAllPoolStats()

    for (const stats of allStats) {
      const isHighUtilization = stats.utilizationPercent >= this.options.warnThreshold
      const hasWaiting = stats.waitingCount > 0

      const logData = {
        pool: stats.poolName,
        total: stats.totalCount,
        idle: stats.idleCount,
        waiting: stats.waitingCount,
        utilizationPercent: stats.utilizationPercent,
      }

      poolConnectionsTotal.set({ pool: stats.poolName }, stats.totalCount)
      poolConnectionsIdle.set({ pool: stats.poolName }, stats.idleCount)
      poolConnectionsWaiting.set({ pool: stats.poolName }, stats.waitingCount)
      poolUtilizationPercent.set({ pool: stats.poolName }, stats.utilizationPercent)

      const pool = this.pools.get(stats.poolName)
      const connected = pool ? countConnected(pool) : null
      const unconnected = connected === null ? 0 : stats.totalCount - connected
      const priorSamples = unconnected > 0 ? (this.unconnectedSamples.get(stats.poolName) ?? 0) : 0
      this.unconnectedSamples.set(stats.poolName, unconnected > 0 ? priorSamples + 1 : 0)

      if (unconnected > 0 && priorSamples > 0) {
        logger.error(
          { ...logData, unconnectedClients: unconnected, samples: priorSamples + 1 },
          `Pool '${stats.poolName}' has held ${unconnected} unconnected client(s) for ${priorSamples + 1} samples; ` +
            `they are occupying pool slots without a connection`
        )
      }

      const wantsHolderDetail = hasWaiting || stats.utilizationPercent >= HOLDER_DETAIL_THRESHOLD_PERCENT
      const holderData = wantsHolderDetail
        ? (() => {
            const checkouts = this.checkouts.get(stats.poolName) ?? new Map<PoolClient, Checkout>()
            const holders = Object.fromEntries(
              describeHolders(checkouts, Date.now()).map((holder, index) => [`holder${index}`, holder])
            )
            return { held: checkouts.size, ...holders }
          })()
        : {}
      if (hasWaiting) {
        logger.warn(
          { ...logData, ...holderData },
          `Pool '${stats.poolName}' has ${stats.waitingCount} waiting client(s)`
        )
      } else if (isHighUtilization) {
        logger.warn(
          { ...logData, ...holderData },
          `Pool '${stats.poolName}' utilization at ${stats.utilizationPercent}%`
        )
      } else if (!this.options.disableLogging) {
        logger[this.options.logLevel](logData, `Pool stats for '${stats.poolName}'`)
      }
    }
  }
}
