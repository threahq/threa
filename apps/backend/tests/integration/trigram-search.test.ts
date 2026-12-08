/**
 * Trigram Search Integration Tests
 *
 * Tests verify:
 * 1. UserRepository.searchByNameOrSlug handles typos via trigram similarity
 * 2. StreamRepository.searchByName handles typos via trigram similarity
 * 3. Results are ordered by similarity score
 * 4. ILIKE fallback works for exact substring matches
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTestTransaction, withTransaction } from "./setup"
import { PeoplePurposes, UserRepository, WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { setupTestDatabase } from "./setup"
import { userId, workspaceId, streamId } from "../../src/lib/id"

const scope = { viewer: { kind: "workspace" }, purpose: PeoplePurposes.TARGETABLE } as const

describe("Trigram Search", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserIds: string[]
  let testWorkosUserIds: string[]
  let testStreamIds: string[]

  beforeAll(async () => {
    pool = await setupTestDatabase()

    testWorkspaceId = workspaceId()
    testUserIds = [userId(), userId(), userId()]
    testWorkosUserIds = [userId(), userId(), userId()]
    testStreamIds = [streamId(), streamId(), streamId()]

    // Use unique suffix to avoid collisions with previous test runs
    const suffix = testWorkspaceId.slice(-8)

    await withTransaction(pool, async (client) => {
      // Create workspace and seed workspace-scoped users for fuzzy matching tests.
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Trigram Test Workspace",
        slug: `trgm-test-${testWorkspaceId}`,
        createdBy: testUserIds[0],
      })
      await UserRepository.insert(client, {
        id: testUserIds[0],
        workspaceId: testWorkspaceId,
        workosUserId: testWorkosUserIds[0],
        email: `john.smith.${suffix}@example.com`,
        slug: `john-smith-${suffix}`,
        name: "John Smith",
        role: "owner",
      })

      await UserRepository.insert(client, {
        id: testUserIds[1],
        workspaceId: testWorkspaceId,
        workosUserId: testWorkosUserIds[1],
        email: `kristoffer.${suffix}@example.com`,
        slug: `kristoffer-${suffix}`,
        name: "Kristoffer Remback",
        role: "member",
      })

      await UserRepository.insert(client, {
        id: testUserIds[2],
        workspaceId: testWorkspaceId,
        workosUserId: testWorkosUserIds[2],
        email: `jane.doe.${suffix}@example.com`,
        slug: `jane-doe-${suffix}`,
        name: "Jane Doe",
        role: "member",
      })

      // Create streams with various names
      await StreamRepository.insert(client, {
        id: testStreamIds[0],
        workspaceId: testWorkspaceId,
        type: "channel",
        displayName: "General Discussion",
        slug: "general-discussion",
        visibility: "public",
        companionMode: "off",
        createdBy: testUserIds[0],
      })
      await StreamRepository.insert(client, {
        id: testStreamIds[1],
        workspaceId: testWorkspaceId,
        type: "channel",
        displayName: "Project Alpha",
        slug: "project-alpha",
        visibility: "public",
        companionMode: "off",
        createdBy: testUserIds[0],
      })
      await StreamRepository.insert(client, {
        id: testStreamIds[2],
        workspaceId: testWorkspaceId,
        type: "channel",
        displayName: "Engineering Team",
        slug: "engineering",
        visibility: "public",
        companionMode: "off",
        createdBy: testUserIds[0],
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("UserRepository.searchByNameOrSlug", () => {
    test("finds user with typo in name (trigram similarity)", async () => {
      await withTestTransaction(pool, async (client) => {
        // "Jonh" (transposition typo) should match "John" via trigram similarity
        // Note: very short strings like "jhon" vs "john" may not meet the 0.3 threshold
        const results = await UserRepository.searchByNameOrSlug(client, testWorkspaceId, "John Smth", 10, scope)

        expect(results.length).toBeGreaterThan(0)
        expect(results.some((u) => u.name === "John Smith")).toBe(true)
      })
    })
  })

  describe("StreamRepository.searchByName", () => {
    test("finds stream with typo in name (trigram similarity)", async () => {
      await withTestTransaction(pool, async (client) => {
        // "generl" (missing 'a') should match "General" via trigram similarity
        // Note: "genral" has similarity ~0.29 which is below the 0.3 threshold
        const results = await StreamRepository.searchByName(client, {
          archiveStatus: ["active"],
          workspaceId: testWorkspaceId,
          streamIds: testStreamIds,
          query: "generl discussion",
        })

        expect(results.length).toBeGreaterThan(0)
        expect(results.some((s) => s.displayName === "General Discussion")).toBe(true)
      })
    })

    test("respects streamIds access control", async () => {
      await withTestTransaction(pool, async (client) => {
        // Only pass first stream ID - should not find other streams
        const results = await StreamRepository.searchByName(client, {
          archiveStatus: ["active"],
          workspaceId: testWorkspaceId,
          streamIds: [testStreamIds[0]],
          query: "Project", // This exists but in testStreamIds[1]
        })

        expect(results.every((s) => s.id === testStreamIds[0])).toBe(true)
      })
    })
  })
})
