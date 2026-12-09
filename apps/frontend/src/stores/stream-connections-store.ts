import { useCallback, useEffect, useState } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { StreamConnectionErrorCodes, type StreamConnection } from "@threahq/types"
import { ApiError } from "@/api/client"
import { streamConnectionsApi } from "@/api/stream-connections"
import { useSocketReconnectCount } from "@/contexts"
import { db, type CachedStreamConnection } from "@/db"

export function useStreamConnections(workspaceId: string, streamId: string): CachedStreamConnection[] | undefined {
  return useLiveQuery(
    () => db.streamConnections.where("[workspaceId+streamId]").equals([workspaceId, streamId]).reverse().toArray(),
    [workspaceId, streamId]
  )
}

export async function putStreamConnection(workspaceId: string, connection: StreamConnection): Promise<void> {
  await db.transaction("rw", db.streamConnections, async () => {
    const current = await db.streamConnections.get([workspaceId, connection.id])
    if (current && current.revision >= connection.revision) return
    await db.streamConnections.put({ ...connection, workspaceId, _cachedAt: Date.now() })
    if (connection.role === "partner" && connection.state !== "active") {
      await db.streamConnections
        .where("[workspaceId+streamId]")
        .equals([workspaceId, connection.streamId])
        .filter((row) => row.role === "peer")
        .delete()
    }
  })
}

export async function seedStreamConnections(
  workspaceId: string,
  streamId: string,
  connections: StreamConnection[],
  fetchStartedAt: number
): Promise<void> {
  await db.transaction("rw", db.streamConnections, async () => {
    const current = await db.streamConnections.where("[workspaceId+streamId]").equals([workspaceId, streamId]).toArray()
    const fetchedIds = new Set(connections.map((c) => c.id))
    const stale = current.filter((row) => !fetchedIds.has(row.id) && row._cachedAt < fetchStartedAt)
    await db.streamConnections.bulkDelete(stale.map((row): [string, string] => [workspaceId, row.id]))

    const revisions = new Map(current.map((row) => [row.id, row.revision]))
    const cachedAt = Date.now()
    const newer = connections.filter((c) => (revisions.get(c.id) ?? 0) < c.revision)
    await db.streamConnections.bulkPut(newer.map((c) => ({ ...c, workspaceId, _cachedAt: cachedAt })))
  })
}

export async function refreshStreamConnections(workspaceId: string, streamId: string): Promise<void> {
  const startedAt = Date.now()
  const connections = await streamConnectionsApi.list(workspaceId, streamId)
  await seedStreamConnections(workspaceId, streamId, connections, startedAt)
}

export async function createStreamConnectionInvite(
  workspaceId: string,
  streamId: string,
  keepToken: (connectionId: string, token: string) => void
): Promise<void> {
  const { connection, token } = await streamConnectionsApi.createInvite(workspaceId, streamId)
  keepToken(connection.id, token)
  await putStreamConnection(workspaceId, connection)
}

export function revokeStreamConnection(workspaceId: string, streamId: string, connectionId: string) {
  return changeStreamConnection(workspaceId, streamId, () => streamConnectionsApi.revoke(workspaceId, connectionId))
}

export function disconnectStreamConnection(workspaceId: string, streamId: string, connectionId: string) {
  return changeStreamConnection(workspaceId, streamId, () => streamConnectionsApi.disconnect(workspaceId, connectionId))
}

async function changeStreamConnection(workspaceId: string, streamId: string, change: () => Promise<StreamConnection>) {
  try {
    await putStreamConnection(workspaceId, await change())
  } catch (error) {
    if (isStaleRow(error)) await refreshStreamConnections(workspaceId, streamId).catch(() => undefined)
    throw error
  }
}

function isStaleRow(error: unknown): boolean {
  return (
    ApiError.isApiError(error) &&
    (error.code === StreamConnectionErrorCodes.ALREADY_ACCEPTED || error.code === StreamConnectionErrorCodes.NOT_FOUND)
  )
}

export type StreamConnectionsLoad = "loading" | "loaded" | "failed"

export function useLoadStreamConnections(
  workspaceId: string,
  streamId: string
): { status: StreamConnectionsLoad; error: unknown; retry: () => void } {
  const reconnectCount = useSocketReconnectCount()
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{ key: string; status: "loaded" | "failed"; error?: unknown } | null>(null)
  const key = `${workspaceId}/${streamId}/${attempt}`

  useEffect(() => {
    let cancelled = false
    refreshStreamConnections(workspaceId, streamId).then(
      () => !cancelled && setSettled({ key, status: "loaded" }),
      (error: unknown) => !cancelled && setSettled({ key, status: "failed", error })
    )
    return () => {
      cancelled = true
    }
  }, [workspaceId, streamId, key, reconnectCount])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const current = settled?.key === key ? settled : null
  return { status: current?.status ?? "loading", error: current?.error, retry }
}
