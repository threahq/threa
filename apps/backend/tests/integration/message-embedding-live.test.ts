/**
 * The live embedding path's hash guard, against the real schema (INV-68):
 * unchanged text costs no model call, and a write that lost the race to a
 * concurrent embed re-reads the text and lands without a second model call.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupIsolatedTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService } from "../../src/features/streams"
import { EventService, type Message } from "../../src/features/messaging"
import {
  MessageIndexRepository,
  embedMessageWithContext,
  hashEmbeddingText,
  loadMessageEmbeddingText,
  type EmbeddingServiceLike,
} from "@threahq/memory"
import { workspaceId } from "../../src/lib/id"
import { AuthorTypes, StreamTypes, Visibilities } from "@threahq/types"

const EMBEDDING_DIM = 1536

function unitVector(index: number): number[] {
  const vector = new Array(EMBEDDING_DIM).fill(0)
  vector[index] = 1
  return vector
}

describe("embedMessageWithContext hash guard", () => {
  let pool: Pool
  let cleanup: () => Promise<void>
  const wsId = workspaceId()
  let message: Message

  async function readRow() {
    const row = await pool.query<{ embedding: string | null; embedding_source_hash: string | null }>(
      "SELECT embedding::text AS embedding, embedding_source_hash FROM messages WHERE id = $1",
      [message.id]
    )
    return row.rows[0]
  }

  beforeAll(async () => {
    ;({ pool, cleanup } = await setupIsolatedTestDatabase("message_embedding_live"))
    let ownerId = ""
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Live Embedding WS",
        slug: `embed-live-ws-${wsId}`,
        createdBy: wsId,
      })
      ownerId = (await addTestMember(client, wsId, `owner-${wsId.slice(-8)}`)).id
    })
    const channel = await new StreamService(pool).create({
      workspaceId: wsId,
      type: StreamTypes.CHANNEL,
      slug: `embed-live-${wsId.slice(-8)}`,
      visibility: Visibilities.PUBLIC,
      createdBy: ownerId,
    })
    message = await new EventService(pool).createMessage({
      workspaceId: wsId,
      streamId: channel.id,
      authorId: ownerId,
      authorType: AuthorTypes.USER,
      ...testMessageContent("a message embedded once, then left alone"),
    })
  }, 30_000)

  afterAll(async () => {
    await cleanup()
  }, 30_000)

  test("should embed once and skip the model call when the same text comes around again", async () => {
    const calls: string[] = []
    const embeddingService: EmbeddingServiceLike = {
      async embed(text) {
        calls.push(text)
        return unitVector(0)
      },
      async embedBatch(texts) {
        return texts.map(() => unitVector(0))
      },
    }

    await embedMessageWithContext({ pool, embeddingService }, wsId, message)
    await embedMessageWithContext({ pool, embeddingService }, wsId, message)

    const text = await loadMessageEmbeddingText(pool, wsId, message)
    expect({ calls, row: await readRow() }).toEqual({
      calls: [text],
      row: { embedding: `[${unitVector(0).join(",")}]`, embedding_source_hash: hashEmbeddingText(text!) },
    })
  })

  test("should re-read and land when another embed wrote while the model call was in flight", async () => {
    const calls: string[] = []
    const embeddingService: EmbeddingServiceLike = {
      async embed(text) {
        calls.push(text)
        await MessageIndexRepository.updateEmbeddings(pool, wsId, [
          { id: message.id, embedding: unitVector(1), sourceHash: "newer-text", expectedSourceHash: null },
        ])
        return unitVector(2)
      },
      async embedBatch(texts) {
        return texts.map(() => unitVector(2))
      },
    }
    await pool.query("UPDATE messages SET embedding = NULL, embedding_source_hash = NULL WHERE id = $1", [message.id])

    await embedMessageWithContext({ pool, embeddingService }, wsId, message)

    const text = await loadMessageEmbeddingText(pool, wsId, message)
    expect({ calls, row: await readRow() }).toEqual({
      calls: [text],
      row: { embedding: `[${unitVector(2).join(",")}]`, embedding_source_hash: hashEmbeddingText(text!) },
    })
  })

  test("should not write the embedding of text the message was edited away from while the model call was in flight", async () => {
    const shortened = "Moved"
    const embeddingService: EmbeddingServiceLike = {
      async embed() {
        await pool.query("UPDATE messages SET content_markdown = $1 WHERE id = $2", [shortened, message.id])
        await MessageIndexRepository.clearEmbedding(pool, wsId, message.id, shortened)
        return unitVector(3)
      },
      async embedBatch(texts) {
        return texts.map(() => unitVector(3))
      },
    }
    await pool.query("UPDATE messages SET embedding_source_hash = 'older-text' WHERE id = $1", [message.id])

    const outcome = await embedMessageWithContext({ pool, embeddingService }, wsId, message).then(
      () => "written",
      () => "handed back to the queue"
    )

    expect({ outcome, row: await readRow() }).toEqual({
      outcome: "handed back to the queue",
      row: { embedding: null, embedding_source_hash: null },
    })
  })
})
