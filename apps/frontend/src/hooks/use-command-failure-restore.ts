import { useCallback, useEffect, useRef, useState } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import type { CommandDispatchedPayload, CommandFailedPayload, JSONContent } from "@threahq/types"
import { db, type CachedEvent } from "@/db"
import { getPromotedStreamId } from "@/lib/draft-promotions"
import { queueContentHandoff } from "@/stores/composer-handoff-store"

type CommandRunStatus = "dispatched" | "completed" | "failed"

export interface CommandRun {
  event: CachedEvent
  payload: CommandDispatchedPayload
  status: CommandRunStatus
  settledAt?: string
}

const NO_RUNS: CommandRun[] = []

async function readCommandRuns(
  workspaceId: string,
  streamIds: readonly string[],
  include: (event: CachedEvent) => boolean
): Promise<CommandRun[]> {
  const dispatched = await db.events
    .where("[workspaceId+streamId+eventType]")
    .anyOf(streamIds.map((streamId) => [workspaceId, streamId, "command_dispatched"]))
    .filter(include)
    .toArray()
  if (dispatched.length === 0) return NO_RUNS

  const commandIds = new Set(dispatched.map((event) => (event.payload as CommandDispatchedPayload).commandId))
  const terminal = await db.events
    .where("[workspaceId+streamId+eventType]")
    .anyOf(
      streamIds.flatMap((streamId) => [
        [workspaceId, streamId, "command_completed"],
        [workspaceId, streamId, "command_failed"],
      ])
    )
    .filter((event) => commandIds.has((event.payload as CommandFailedPayload).commandId))
    .toArray()
  const settledByCommandId = new Map<string, { status: CommandRunStatus; settledAt: string }>()
  for (const event of terminal) {
    const commandId = (event.payload as CommandFailedPayload).commandId
    if (settledByCommandId.get(commandId)?.status !== "failed") {
      settledByCommandId.set(commandId, {
        status: event.eventType === "command_failed" ? "failed" : "completed",
        settledAt: event.createdAt,
      })
    }
  }

  return dispatched.map((event) => {
    const payload = event.payload as CommandDispatchedPayload
    const settled = settledByCommandId.get(payload.commandId)
    return { event, payload, status: settled?.status ?? "dispatched", settledAt: settled?.settledAt }
  })
}

async function withPromotedStreamIds(workspaceId: string, streamId: string): Promise<string[]> {
  const promoting = await db.pendingOperations
    .where("type")
    .equals("dispatch_command")
    .filter((op) => op.workspaceId === workspaceId && op.payload.draftId === streamId)
    .toArray()
  const ids = new Set<unknown>([
    streamId,
    getPromotedStreamId(workspaceId, streamId),
    ...promoting.flatMap((op) => [op.payload.streamId, op.payload.promotedStreamId]),
  ])
  return [...ids].filter((id): id is string => typeof id === "string")
}

export function useCommandRuns(workspaceId: string, streamId: string, names: readonly string[]): CommandRun[] {
  return (
    useLiveQuery(async () => {
      const runs = await readCommandRuns(workspaceId, await withPromotedStreamIds(workspaceId, streamId), (event) =>
        names.includes((event.payload as CommandDispatchedPayload).name)
      )
      return runs.length === 0 ? NO_RUNS : runs.sort((a, b) => a.event._sequenceNum - b.event._sequenceNum)
    }, [workspaceId, streamId, names]) ?? NO_RUNS
  )
}

export function useCommandFailureRestore(
  workspaceId: string,
  streamId: string
): (optimisticEventId: string, content: JSONContent) => void {
  const [tracked, setTracked] = useState<ReadonlyMap<string, JSONContent>>(() => new Map())
  const handledRef = useRef<Set<string>>(new Set())

  const remember = useCallback((optimisticEventId: string, content: JSONContent) => {
    setTracked((previous) => new Map(previous).set(optimisticEventId, content))
  }, [])

  const settled = useLiveQuery(async () => {
    if (tracked.size === 0) return []
    const runs = await readCommandRuns(workspaceId, [streamId], (event) => {
      const payload = event.payload as CommandDispatchedPayload
      return tracked.has(event.id) || (payload.clientCommandId != null && tracked.has(payload.clientCommandId))
    })
    return runs.flatMap((run) => {
      if (run.status === "dispatched") return []
      const optimisticId = tracked.has(run.event.id) ? run.event.id : run.payload.clientCommandId
      return optimisticId ? [{ optimisticId, failed: run.status === "failed" }] : []
    })
  }, [workspaceId, streamId, tracked])

  useEffect(() => {
    if (!settled?.length) return
    const handled: string[] = []
    for (const outcome of settled) {
      if (handledRef.current.has(outcome.optimisticId)) continue
      handledRef.current.add(outcome.optimisticId)
      handled.push(outcome.optimisticId)
      const content = tracked.get(outcome.optimisticId)
      if (outcome.failed && content) queueContentHandoff(workspaceId, streamId, content.content ?? [])
    }
    if (handled.length === 0) return
    setTracked((previous) => {
      const next = new Map(previous)
      for (const id of handled) next.delete(id)
      return next
    })
  }, [settled, workspaceId, streamId, tracked])

  return remember
}
