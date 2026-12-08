/**
 * E2E sealed-stream-name integration tests.
 *
 * Exercises the runtime path that unit tests can't: the additive migration
 * columns on `e2e_streams`, `updateSealedName`'s BYTEA + JSONB binding, the
 * `streams ⋈ e2e_streams` read projection, and `mapRowToStream`'s base64
 * surfacing — end-to-end against a real Postgres.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { StreamTypes } from "@threahq/types"
import { setupTestDatabase, withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { userId, workspaceId, streamId } from "../../src/lib/id"

const ENVELOPE = { v: 2, keyGeneration: 0, iv: "aXYxMjM0NTY3OA==", aad: "c3RyZWFtfG5hbWV8MA==" }

describe("E2E sealed stream name", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  /** Insert a workspace + member + scratchpad, optionally marking it E2E. */
  async function seedStream(e2e: boolean): Promise<{ wsId: string; sId: string; ownerId: string }> {
    const wsId = workspaceId()
    let ownerId = userId()
    const sId = streamId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Sealed Name WS",
        slug: `sealed-name-${wsId}`,
        createdBy: ownerId,
      })
      ownerId = (await addTestMember(client, wsId, ownerId)).id
      await StreamRepository.insert(client, {
        id: sId,
        workspaceId: wsId,
        type: StreamTypes.SCRATCHPAD,
        createdBy: ownerId,
      })
      if (e2e) {
        await E2eStreamsRepository.markStreamE2e(client, {
          streamId: sId,
          workspaceId: wsId,
          ownerUserId: ownerId,
          ownerUserKeyId: "e2ek_owner",
        })
      }
    })
    return { wsId, sId, ownerId }
  }

  test("blocking title lock waits for a contending stream transaction", async () => {
    const { wsId, sId } = await seedStream(true)
    const holder = await pool.connect()
    const waiter = await pool.connect()
    try {
      await holder.query("BEGIN")
      await StreamRepository.findByIdForUpdateBlocking(holder, wsId, sId)
      let acquired = false
      const waiting = StreamRepository.findByIdForUpdateBlocking(waiter, wsId, sId).then((stream) => {
        acquired = true
        return stream
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(acquired).toBe(false)
      await holder.query("COMMIT")
      expect((await waiting)?.id).toBe(sId)
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined)
      holder.release()
      waiter.release()
    }
  })

  test("stores the sealed name and surfaces it (base64 + envelope) on the joined stream", async () => {
    const { wsId, sId } = await seedStream(true)
    const ciphertext = Buffer.from("sealed-display-name-ciphertext").toString("base64")

    const updated = await E2eStreamsRepository.updateSealedName(pool, wsId, sId, { ciphertext, envelope: ENVELOPE })
    expect(updated).toBe(true)
    expect(await E2eStreamsRepository.getSealedName(pool, wsId, sId)).toEqual({ ciphertext, envelope: ENVELOPE })

    const stream = await StreamRepository.findById(pool, wsId, sId)
    expect(stream?.e2eEnabled).toBe(true)
    expect(stream?.sealedNameCiphertext).toBe(ciphertext)
    expect(stream?.sealedNameEnvelope).toEqual(ENVELOPE)
  })

  test("updateSealedName is fenced by the observed key generation", async () => {
    const { wsId, sId } = await seedStream(true)
    expect(
      await E2eStreamsRepository.updateSealedName(
        pool,
        wsId,
        sId,
        { ciphertext: Buffer.from("stale").toString("base64"), envelope: ENVELOPE },
        1
      )
    ).toBe(false)
    expect(await E2eStreamsRepository.getSealedName(pool, wsId, sId)).toBeNull()
  })

  test("stores a generated sealed title and its revision atomically", async () => {
    const { wsId, sId } = await seedStream(true)
    const ciphertext = Buffer.from("generated-title").toString("base64")

    await withTransaction(pool, async (client) => {
      const locked = await StreamRepository.findByIdForUpdateBlocking(client, wsId, sId)
      expect(locked?.displayNameSource).toBeNull()
      expect(
        await StreamRepository.updateDisplayName(client, {
          workspaceId: wsId,
          streamId: sId,
          displayName: null,
          source: "generated",
          expectedRevision: locked!.displayNameRevision,
          expectedSource: null,
        })
      ).not.toBeNull()
      expect(await E2eStreamsRepository.updateSealedName(client, wsId, sId, { ciphertext, envelope: ENVELOPE })).toBe(
        true
      )
    })

    expect(await StreamRepository.findById(pool, wsId, sId)).toMatchObject({
      sealedNameCiphertext: ciphertext,
      displayNameSource: "generated",
      displayNameRevision: 1,
      displayNameUpdatedByUserId: null,
    })
  })
})
