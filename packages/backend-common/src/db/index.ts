import { Pool, PoolClient, PoolConfig, QueryConfig, QueryResult, QueryResultRow } from "pg"
import { sql } from "squid/pg"
// eslint-disable-next-line threa/no-inline-id-minting -- savepoint names are per-connection SQL labels, not persisted ids
import { ulid } from "ulid"
import { logger } from "../logger"
import { holdingConnection } from "./connection-hold"
import { WorkspacePool, type WorkspacePoolOptions } from "./workspace-pool"

export { sql }

export interface Querier {
  query<R extends QueryResultRow = QueryResultRow>(
    queryTextOrConfig: string | QueryConfig,
    values?: unknown[]
  ): Promise<QueryResult<R>>
}

const DEFAULT_POOL_CONFIG: Partial<PoolConfig> = {
  max: 30,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  options: "-c jit=off",
}

export function createDatabasePool(connectionString: string, config?: Partial<PoolConfig>): Pool {
  return logPoolErrors(
    new Pool({
      connectionString,
      ...DEFAULT_POOL_CONFIG,
      ...config,
      options: [DEFAULT_POOL_CONFIG.options, config?.options].filter(Boolean).join(" "),
    })
  )
}

function logPoolErrors<P extends Pool>(pool: P): P {
  pool.on("error", (err: Error & { code?: string }) => {
    if (err.code === "57P05") {
      logger.info(
        {
          code: err.code,
          message: err.message,
        },
        "Connection killed by PostgreSQL idle-session timeout (expected with idle_session_timeout=60s)"
      )
      return
    }

    logger.error({ err, code: err.code }, "Unexpected database pool error")
  })
  return pool
}

export interface DatabasePools {
  main: Pool
  realtime: Pool
  listen: Pool
  owner: Pool
}

export interface DatabasePoolSizes {
  mainMax: number
  listenMax: number
  realtimeMax: number
}

export const SystemScopeRoles = {
  BYPASS: "threa_system",
  TABLE_OWNER: "none",
} as const
export type SystemScopeRole = (typeof SystemScopeRoles)[keyof typeof SystemScopeRoles]

interface DatabasePoolOptions extends DatabasePoolSizes {
  enforceRls: boolean
  onMissingScope?: WorkspacePoolOptions["onMissingScope"]
  systemRole?: SystemScopeRole
}

export function createDatabasePools(
  connectionString: string,
  {
    mainMax,
    listenMax,
    realtimeMax,
    enforceRls,
    onMissingScope,
    systemRole = SystemScopeRoles.BYPASS,
  }: DatabasePoolOptions
): DatabasePools {
  const roles = { workspace: "threa_app", system: systemRole }
  const scopedPool = (max: number) =>
    enforceRls
      ? logPoolErrors(new WorkspacePool({ connectionString, ...DEFAULT_POOL_CONFIG, max }, { roles, onMissingScope }))
      : createDatabasePool(connectionString, { max })

  const main = scopedPool(mainMax)
  const listen = createDatabasePool(connectionString, { max: listenMax, idleTimeoutMillis: 60000 })
  listen.on("connect", (client) => {
    client.on("error", (err) => logger.warn({ err }, "LISTEN connection lost"))
  })
  const realtime = scopedPool(realtimeMax)
  const owner = createDatabasePool(connectionString, { max: 1, idleTimeoutMillis: 10000 })

  logger.info({ mainMax, listenMax, realtimeMax, enforceRls }, "Database pools created")

  return { main, listen, realtime, owner }
}

function isRecoverableConnectionError(err: unknown): boolean {
  const error = err as Error & { code?: string }
  return error.code === "57P05" || error.code === "ECONNRESET"
}

function isRetryableTransactionError(err: unknown): boolean {
  const error = err as Error & { code?: string }
  return error.code === "40P01" || error.code === "40001"
}

const MAX_TRANSACTION_ATTEMPTS = 3

function isPoolClient(db: Pool | PoolClient): db is PoolClient {
  return "release" in db && typeof db.release === "function"
}

export interface TransactionOptions {
  isolation?: "repeatable read" | "serializable"
  readOnly?: boolean
  lockTimeout?: `${number}ms` | `${number}s`
}

function beginStatement(options: TransactionOptions): string {
  const isolation = options.isolation ? ` ISOLATION LEVEL ${options.isolation.toUpperCase()}` : ""
  return `BEGIN${isolation}${options.readOnly ? " READ ONLY" : ""}`
}

function lockTimeoutStatement(lockTimeout: string): string {
  if (!/^\d+(?:ms|s)$/.test(lockTimeout))
    throw new Error(`lockTimeout must be like "5s" or "500ms", got: ${lockTimeout}`)
  return `SET LOCAL lock_timeout = '${lockTimeout}'`
}

export async function withTransaction<T>(
  db: Pool,
  callback: (client: PoolClient) => Promise<T>,
  options?: TransactionOptions
): Promise<T>
export async function withTransaction<T>(
  db: Pool | PoolClient,
  callback: (client: PoolClient) => Promise<T>
): Promise<T>
export async function withTransaction<T>(
  db: Pool | PoolClient,
  callback: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {}
): Promise<T> {
  if (isPoolClient(db)) {
    if (Object.keys(options).length > 0) {
      throw new Error("Transaction options apply only to a new transaction; a PoolClient nests as a savepoint")
    }
    // eslint-disable-next-line threa/no-inline-id-minting -- savepoint names are per-connection SQL labels, not persisted ids
    const savepointName = `sp_${ulid()}`
    await db.query(`SAVEPOINT ${savepointName}`)
    try {
      const result = await callback(db)
      await db.query(`RELEASE SAVEPOINT ${savepointName}`)
      return result
    } catch (error) {
      await db.query(`ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => {})
      throw error
    }
  }

  const begin = beginStatement(options)
  const setLockTimeout = options.lockTimeout ? lockTimeoutStatement(options.lockTimeout) : null
  let lastError: unknown

  for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt++) {
    const client = await db.connect()
    let released = false
    try {
      await client.query(begin)
      if (setLockTimeout) await client.query(setLockTimeout)
      const result = await holdingConnection(() => callback(client))
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {})

      lastError = error
      const isLastAttempt = attempt === MAX_TRANSACTION_ATTEMPTS - 1

      if (attempt === 0 && isRecoverableConnectionError(error)) {
        logger.debug(
          { err: error, attempt: attempt + 1 },
          "Transaction failed with recoverable connection error, retrying..."
        )
        released = true
        client.release(true)
        continue
      }

      if (!isLastAttempt && isRetryableTransactionError(error)) {
        logger.debug(
          { err: error, attempt: attempt + 1 },
          "Transaction failed with retryable serialization error, retrying..."
        )
        released = true
        client.release()
        await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20))
        continue
      }

      throw error
    } finally {
      if (!released) client.release()
    }
  }

  throw lastError
}

export async function withClient<T>(pool: Pool, callback: (client: PoolClient) => Promise<T>): Promise<T> {
  let lastError: unknown

  for (let attempt = 0; attempt < 2; attempt++) {
    const client = await pool.connect()
    let released = false
    try {
      return await holdingConnection(() => callback(client))
    } catch (error) {
      lastError = error

      if (attempt === 0 && isRecoverableConnectionError(error)) {
        logger.debug(
          { err: error, attempt: attempt + 1 },
          "Query failed with recoverable connection error, retrying..."
        )
        released = true
        client.release(true)
        continue
      }

      throw error
    } finally {
      if (!released) client.release()
    }
  }

  throw lastError
}

export async function warmPool(pool: Pool, count: number = 10): Promise<void> {
  const clients: PoolClient[] = []

  try {
    for (let i = 0; i < count; i++) {
      const client = await pool.connect()
      clients.push(client)
    }

    await Promise.all(clients.map((client) => client.query("SELECT 1")))
  } finally {
    for (const client of clients) {
      client.release()
    }
  }
}
