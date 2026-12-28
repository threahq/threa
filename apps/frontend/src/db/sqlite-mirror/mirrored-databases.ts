import type { Database } from "@sqlite.org/sqlite-wasm"
import type sqlite3InitModule from "@sqlite.org/sqlite-wasm"
import { ThreaDatabase } from "../database"
import { SqliteMirror, type MirrorCoordination, type MirrorDeadlines } from "./client"
import type { MirrorReply, MirrorRequest, MirrorTransport } from "./protocol"
import { LONGEST_TIMER_MS, createBus, inProcessTransport } from "./test-harness"

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>

export const READS: ReadonlySet<string> = new Set(["get", "getMany", "query", "count"])

export interface MirroredOptions {
  primary?: boolean
  bus?: ReturnType<typeof createBus>
  name?: string
  sqlite?: Database
  failReads?: (request: MirrorRequest) => boolean
  beforeRequest?: (request: MirrorRequest) => Promise<void> | undefined
  intercept?: (request: MirrorRequest, next: () => Promise<MirrorReply>) => Promise<MirrorReply>
  deadlines?: Partial<MirrorDeadlines>
  owner?: string
  workerStarted?: Promise<void>
  failOpen?: boolean
  claimAnswered?: Promise<void>
}

export function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

export async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

function withDelayedClaim(coordination: MirrorCoordination, answered: Promise<void>): MirrorCoordination {
  return { ...coordination, claim: (onChange) => void answered.then(() => coordination.claim(onChange)) }
}

let counter = 0

export function mirroredDatabases(sqlite3: Sqlite3, owned: Array<() => void>) {
  function openMirrored(options: MirroredOptions = {}) {
    counter += 1
    const name = options.name ?? `mirrored_${counter}_${Date.now()}`
    const database = new ThreaDatabase(name, options.owner)
    owned.push(() => database.close())
    let sqlite = options.sqlite
    if (!sqlite) {
      const created: Database = new sqlite3.oo1.DB(":memory:")
      owned.push(() => created.close())
      sqlite = created
    }
    const log: MirrorRequest["type"][] = []
    const bus = options.bus ?? createBus()
    const transport = (): MirrorTransport => {
      const inner = inProcessTransport(sqlite, log)
      const send = async (request: MirrorRequest): Promise<MirrorReply> => {
        await options.workerStarted
        await options.beforeRequest?.(request)
        if (request.type === "open" && options.failOpen) throw new Error("The worker failed to start")
        if (READS.has(request.type) && options.failReads?.(request))
          return { ok: false, error: "SQLiteError", message: "disk I/O error" }
        return inner.request(request)
      }
      return {
        request: (request) => (options.intercept ? options.intercept(request, () => send(request)) : send(request)),
        heardAt: inner.heardAt,
        close: inner.close,
      }
    }
    const coordination = bus.coordination()
    const mirror = new SqliteMirror({
      database,
      coordination: options.claimAnswered ? withDelayedClaim(coordination, options.claimAnswered) : coordination,
      createTransport: transport,
      deadlines: { workerMs: LONGEST_TIMER_MS, ...options.deadlines },
      primary: options.primary ?? true,
    })
    database.sqliteMirror = mirror
    database.sqliteBoot = mirror.beforeIdbOpen()
    mirror.start()
    const sqliteReads = () => log.filter((type) => READS.has(type)).length
    return { database, sqlite, mirror, bus, coordination, name, log, sqliteReads }
  }

  function plainDatabase(name: string): ThreaDatabase {
    const database = new ThreaDatabase(name)
    owned.push(() => database.close())
    return database
  }

  return { openMirrored, plainDatabase }
}
