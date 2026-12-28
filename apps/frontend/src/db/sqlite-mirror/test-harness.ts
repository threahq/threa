import type { Database } from "@sqlite.org/sqlite-wasm"
import type { MirrorCoordination, ReadWriteMessage } from "./client"
import { createMirrorHandler } from "./handler"
import type { MirrorReply, MirrorRequest, MirrorTransport } from "./protocol"
import type { ModeLock } from "./storage-mode"

export const LONGEST_TIMER_MS = 2 ** 31 - 1

let tabs = 0

export function createBus() {
  const listeners = new Set<(message: ReadWriteMessage) => void>()
  const watchers = new Map<string, Set<() => void>>()
  const queue: Array<(owner: boolean) => void> = []
  let holder: ((owner: boolean) => void) | null = null
  let held: Array<() => void> | null = null
  const sharing = new Set<object>()
  let exclusive: object | null = null
  const waitingForLock: Array<() => void> = []
  const wakeLockWaiters = () => {
    for (const wake of waitingForLock.splice(0)) wake()
  }
  const handOver = () => {
    holder = queue.shift() ?? null
    holder?.(true)
  }
  return {
    hold() {
      held = []
    },
    release() {
      const deliveries = held ?? []
      held = null
      for (const deliver of deliveries) deliver()
    },
    modeLock(): ModeLock & { close(): void } {
      const tab = {}
      return {
        async exclusive() {
          if (exclusive || sharing.size > 0) return null
          exclusive = tab
          return () => {
            if (exclusive !== tab) return
            exclusive = null
            wakeLockWaiters()
          }
        },
        async shared() {
          while (exclusive) await new Promise<void>((wake) => waitingForLock.push(wake))
          sharing.add(tab)
        },
        close() {
          sharing.delete(tab)
          if (exclusive === tab) exclusive = null
          wakeLockWaiters()
        },
      }
    },
    coordination(
      tabId = `tab-${++tabs}`,
      lock?: { close(): void }
    ): MirrorCoordination & { resigned: () => boolean; die: () => void; dispose: () => void } {
      let mine: ((owner: boolean) => void) | null = null
      let resigned = false
      const own = new Set<(message: ReadWriteMessage) => void>()
      const resign = () => {
        resigned = true
        if (holder === mine) handOver()
        else if (mine && queue.includes(mine)) queue.splice(queue.indexOf(mine), 1)
      }
      return {
        tabId,
        watchTab(tab, onGone) {
          const watching = watchers.get(tab) ?? new Set()
          watchers.set(tab, watching)
          watching.add(onGone)
          return () => watching.delete(onGone)
        },
        resigned: () => resigned,
        die() {
          lock?.close()
          for (const listener of own) listeners.delete(listener)
          resign()
          const watching = watchers.get(tabId)
          watchers.delete(tabId)
          for (const onGone of watching ?? []) queueMicrotask(onGone)
        },
        claim(onChange) {
          mine = onChange
          if (!holder) {
            holder = onChange
            onChange(true)
          } else {
            onChange(false)
            queue.push(onChange)
          }
        },
        resign,
        dispose() {
          resign()
          for (const listener of own) listeners.delete(listener)
        },
        broadcast(message) {
          for (const listener of listeners) {
            if (own.has(listener)) continue
            const deliver = () => listener(message)
            if (held) held.push(deliver)
            else queueMicrotask(deliver)
          }
        },
        onBroadcast(listener) {
          own.add(listener)
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    },
  }
}

function asWorkerReply(reply: MirrorReply): Promise<MirrorReply> {
  return new Promise((resolve) => setImmediate(() => resolve(reply)))
}

export function inProcessTransport(sqlite: Database, log: MirrorRequest["type"][] = []): MirrorTransport {
  const openDatabase = async () => ({
    db: sqlite,
    close: () => {},
    timings: {
      wasmMs: 0,
      installMs: 0,
      installAttempts: 1,
      handleCount: 0,
      handleMinMs: 0,
      handleMaxMs: 0,
      handleSpanMs: 0,
      opfsRootMs: 0,
      opfsDirMs: 0,
      opfsFileMs: 0,
      opfsRemoveMs: 0,
      opfsListMs: 0,
      opfsHandleMs: 0,
      opfsSyncIoMs: 0,
      connectMs: 0,
    },
  })
  const handler = createMirrorHandler(openDatabase, { txIdleMs: LONGEST_TIMER_MS })
  let heardAt = 0
  return {
    request: (request) => {
      log.push(request.type)
      return handler.handle(request, () => (heardAt = performance.now())).then(asWorkerReply)
    },
    heardAt: () => heardAt,
    close: () => {},
  }
}
