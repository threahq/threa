import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { StrictMode, type ReactNode } from "react"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import type { JSONContent } from "@threahq/types"
import { db, sequenceToNum, type CachedEvent } from "@/db"
import { peekShareHandoffBatch, resetShareHandoffStoreCache } from "@/stores/composer-handoff-store"
import { useCommandFailureRestore } from "./use-command-failure-restore"

const workspaceId = "ws_1"
const streamId = "stream_1"
const optimisticId = "temp_cmd_1"

const commandDoc: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { name: "spawn" } },
        { type: "text", text: " x" },
      ],
    },
  ],
}

function event(
  id: string,
  eventType: CachedEvent["eventType"],
  payload: Record<string, unknown>,
  overrides: Partial<CachedEvent> = {}
): CachedEvent {
  return {
    id,
    workspaceId,
    streamId,
    sequence: "1000",
    _sequenceNum: sequenceToNum("1000"),
    eventType,
    payload,
    actorId: "usr_1",
    actorType: "user",
    createdAt: "2026-09-16T10:00:00.000Z",
    _cachedAt: 1,
    ...overrides,
  }
}

const optimisticDispatched = () =>
  event(optimisticId, "command_dispatched", {
    commandId: optimisticId,
    name: "spawn",
    args: "x",
    status: "dispatched",
  })

const serverDispatched = () =>
  event("evt_server", "command_dispatched", {
    commandId: "cmd_server",
    clientCommandId: optimisticId,
    name: "spawn",
    args: "x",
    status: "dispatched",
  })

function render() {
  return renderHook(() => useCommandFailureRestore(workspaceId, streamId), {
    wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>,
  })
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
}

function restoredNodes(): JSONContent[] | null {
  const batch = peekShareHandoffBatch(workspaceId, streamId)
  if (!batch) return null
  const handoff = batch.handoffs.find((entry) => entry.kind === "content")
  return handoff?.kind === "content" ? [...handoff.content] : null
}

beforeEach(async () => {
  resetShareHandoffStoreCache()
  await db.events.clear()
})

afterEach(() => {
  cleanup()
  resetShareHandoffStoreCache()
})

describe("useCommandFailureRestore", () => {
  it("should hand the command content back when the local dispatch fails permanently", async () => {
    const { result } = render()
    act(() => result.current(optimisticId, commandDoc))

    await db.events.bulkPut([
      optimisticDispatched(),
      event(
        `${optimisticId}:failed`,
        "command_failed",
        { commandId: optimisticId, error: "Unknown command" },
        { _status: "failed" }
      ),
    ])

    await waitFor(() => expect(restoredNodes()).toEqual(commandDoc.content))
  })

  it("should restore when the server replaced the optimistic row and the command failed later", async () => {
    const { result } = render()
    act(() => result.current(optimisticId, commandDoc))

    await db.events.put(serverDispatched())
    await settle()
    expect(restoredNodes()).toBeNull()

    await db.events.put(
      event("evt_failed", "command_failed", { commandId: "cmd_server", error: "runtime gone" }, { sequence: "1001" })
    )

    await waitFor(() => expect(restoredNodes()).toEqual(commandDoc.content))
  })

  it("should restore nothing when the command completes, even if a failure lands for it afterwards", async () => {
    const { result } = render()
    act(() => result.current(optimisticId, commandDoc))

    await db.events.bulkPut([
      optimisticDispatched(),
      event("evt_done", "command_completed", { commandId: optimisticId }, { sequence: "1001" }),
    ])
    await settle()
    expect(restoredNodes()).toBeNull()

    await db.events.put(
      event(
        `${optimisticId}:failed`,
        "command_failed",
        { commandId: optimisticId, error: "late" },
        { sequence: "1002" }
      )
    )
    await settle()

    expect(peekShareHandoffBatch(workspaceId, streamId)).toBeNull()
  })

  it("should not restore when the same stream id fails in another workspace", async () => {
    const { result } = render()
    act(() => result.current(optimisticId, commandDoc))

    await db.events.bulkPut([
      optimisticDispatched(),
      event(
        `${optimisticId}:failed`,
        "command_failed",
        { commandId: optimisticId, error: "Unknown command" },
        { workspaceId: "ws_2", _status: "failed" }
      ),
    ])
    await settle()

    expect(peekShareHandoffBatch(workspaceId, streamId)).toBeNull()
  })
})
