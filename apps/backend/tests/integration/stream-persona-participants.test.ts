/**
 * Integration tests for stream persona participation tracking.
 *
 * Tests verify that:
 * 1. Persona participation is recorded when a persona sends a message
 * 2. Participation recording is idempotent (only first message creates record)
 * 3. Search can filter by persona participation
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { EventService } from "../../src/features/messaging"
import { StreamPersonaParticipantRepository } from "../../src/features/agents"
import { SearchRepository } from "../../src/features/search"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { streamId, userId, workspaceId, personaId } from "../../src/lib/id"
import { addTestMember, deleteAllStreams, setupTestDatabase, testMessageContent } from "./setup"

describe("Stream Persona Participants", () => {
  let pool: Pool
  let eventService: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    eventService = new EventService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    // Clean up test data between tests
    await pool.query("DELETE FROM stream_persona_participants")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query("DELETE FROM stream_members")
    await deleteAllStreams(pool)
  })

  describe("Participation Recording", () => {
    test("should record participation when persona sends a message", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testPersonaId = personaId()

      // Create a stream first
      await pool.query(
        `INSERT INTO streams (id, workspace_id, type, visibility, created_by)
         VALUES ($1, $2, 'scratchpad', 'private', $3)`,
        [testStreamId, testWorkspaceId, userId()]
      )

      // Send a message as persona
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testPersonaId,
        authorType: "persona",
        ...testMessageContent("Hello from persona!"),
      })

      // Verify participation was recorded
      const hasParticipated = await StreamPersonaParticipantRepository.hasParticipated(
        pool,
        testWorkspaceId,
        testStreamId,
        testPersonaId
      )
      expect(hasParticipated).toBe(true)
    })

    test("should be idempotent - multiple messages create only one record", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testPersonaId = personaId()

      // Create a stream first
      await pool.query(
        `INSERT INTO streams (id, workspace_id, type, visibility, created_by)
         VALUES ($1, $2, 'scratchpad', 'private', $3)`,
        [testStreamId, testWorkspaceId, userId()]
      )

      // Send multiple messages as the same persona
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testPersonaId,
        authorType: "persona",
        ...testMessageContent("First message"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testPersonaId,
        authorType: "persona",
        ...testMessageContent("Second message"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testPersonaId,
        authorType: "persona",
        ...testMessageContent("Third message"),
      })

      // Verify only one participation record exists
      const { rows } = await pool.query(`SELECT persona_id FROM stream_persona_participants WHERE stream_id = $1`, [
        testStreamId,
      ])
      expect(rows).toEqual([{ persona_id: testPersonaId }])
    })
  })

  describe("Search Integration", () => {
    test("should get accessible streams filtered by persona participation", async () => {
      const testWorkspaceId = workspaceId()
      const workosUserId = userId()
      const testPersonaId = personaId()

      // Create 2 streams - user is member of both
      const stream1 = streamId()
      const stream2 = streamId()
      await WorkspaceRepository.insert(pool, {
        id: testWorkspaceId,
        name: "Search Integration Workspace",
        slug: `search-integ-${testWorkspaceId}`,
        createdBy: workosUserId,
      })
      const testUserId = (await addTestMember(pool, testWorkspaceId, workosUserId)).id

      for (const sid of [stream1, stream2]) {
        await pool.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by)
           VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [sid, testWorkspaceId, testUserId]
        )
        await pool.query(`INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES ($1, $2, $3)`, [
          testWorkspaceId,
          sid,
          testUserId,
        ])
      }

      // Persona only participates in stream1
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testPersonaId,
        authorType: "persona",
        ...testMessageContent("Persona in stream 1"),
      })

      // User sends message in both streams (for search content)
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("User in stream 1"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream2,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("User in stream 2"),
      })

      // Get accessible streams with persona filter
      const streamsWithPersona = await SearchRepository.getAccessibleStreamsWithMembers(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        userIds: [testPersonaId],
      })

      // Only stream1 should be returned (where persona participated)
      expect(streamsWithPersona).toHaveLength(1)
      expect(streamsWithPersona).toContain(stream1)
      expect(streamsWithPersona).not.toContain(stream2)
    })
  })
})
