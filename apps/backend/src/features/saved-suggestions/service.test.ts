import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { SavedSuggestionStatuses } from "@threahq/types"
import { SavedSuggestionsService } from "./service"
import { SavedSuggestionsRepository, type SavedSuggestion } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import * as dbModule from "../../db"

const WS = "ws_1"
const STREAM = "stream_1"
const CONV = "conv_1"
const NOW = new Date("2026-06-12T12:00:00.000Z")

function fakeSuggestion(overrides: Partial<SavedSuggestion> = {}): SavedSuggestion {
  return {
    id: "sugg_1",
    workspaceId: WS,
    userId: "usr_1",
    streamId: STREAM,
    conversationId: CONV,
    memoId: null,
    title: "Send the invoice",
    context: "Acme is waiting on it",
    sourceMessageIds: ["msg_1"],
    dueAt: null,
    confidence: 0.9,
    status: SavedSuggestionStatuses.SUGGESTED,
    savedMessageId: null,
    createdAt: NOW,
    statusChangedAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

describe("SavedSuggestionsService.accept", () => {
  afterEach(() => mock.restore())

  it("creates a standalone saved item from the suggestion and marks it accepted", async () => {
    spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
    spyOn(SavedSuggestionsRepository, "findById").mockResolvedValue(fakeSuggestion({ dueAt: NOW }))
    const updateSpy = spyOn(SavedSuggestionsRepository, "updateStatus").mockResolvedValue(
      fakeSuggestion({ status: SavedSuggestionStatuses.ACCEPTED, savedMessageId: "saved_new" })
    )
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const createStandalone = mock(
      async (_params: { title: string; note: string | null; remindAt: Date | null }) =>
        ({
          id: "saved_new",
        }) as any
    )
    const service = new SavedSuggestionsService({
      pool: {} as any,
      savedItemCreator: { createStandalone },
    })

    const result = await service.accept({ workspaceId: WS, userId: "usr_1", suggestionId: "sugg_1" })

    // Title + context + dueAt flow into the saved item.
    expect(createStandalone.mock.calls[0]![0]).toMatchObject({
      title: "Send the invoice",
      note: "Acme is waiting on it",
      remindAt: NOW,
    })
    // updateStatus is guarded on the suggested→accepted transition (idempotent).
    expect(updateSpy.mock.calls[0]![4]).toMatchObject({
      status: SavedSuggestionStatuses.ACCEPTED,
      expectedStatus: SavedSuggestionStatuses.SUGGESTED,
      savedMessageId: "saved_new",
    })
    expect(result.saved.id).toBe("saved_new")
    expect(result.suggestion.status).toBe(SavedSuggestionStatuses.ACCEPTED)
  })

  it("409s when the suggestion is already resolved", async () => {
    spyOn(SavedSuggestionsRepository, "findById").mockResolvedValue(
      fakeSuggestion({ status: SavedSuggestionStatuses.ACCEPTED })
    )
    const service = new SavedSuggestionsService({
      pool: {} as any,
      savedItemCreator: { createStandalone: mock(async () => ({}) as any) },
    })

    await expect(service.accept({ workspaceId: WS, userId: "usr_1", suggestionId: "sugg_1" })).rejects.toMatchObject({
      status: 409,
    })
  })
})
