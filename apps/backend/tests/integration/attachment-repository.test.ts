import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTestTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import {
  AttachmentRepository,
  AttachmentExtractionRepository,
  AttachmentReferenceRepository,
} from "../../src/features/attachments"
import {
  userId,
  workspaceId,
  streamId,
  messageId,
  attachmentId,
  attachmentReferenceId,
  extractionId,
} from "../../src/lib/id"

describe("AttachmentRepository", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()

    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTestTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Attachment Test Workspace",
        slug: `attachment-test-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      await addTestMember(client, testWorkspaceId, testUserId)
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("AttachmentExtractionRepository.insert", () => {
    test("stores model output that contains NUL characters, which Postgres text and jsonb reject", async () => {
      const attId = attachmentId()

      const extraction = await withTestTransaction(pool, async (client) => {
        await AttachmentRepository.insert(client, {
          id: attId,
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          uploadedBy: testUserId,
          filename: "screenshot.jpg",
          mimeType: "image/jpeg",
          sizeBytes: 2048,
          storagePath: "/test/screenshot",
        })

        return AttachmentExtractionRepository.insert(client, {
          id: extractionId(),
          attachmentId: attId,
          workspaceId: testWorkspaceId,
          contentType: "screenshot",
          summary: "A phone\u0000 screenshot",
          fullText: "Battery\u0000 81%",
          structuredData: { headers: ["Setting\u0000"], rows: [["Wi-Fi\u0000", "On"]], "Sheet\u00001": { total: 2 } },
        })
      })

      expect({
        summary: extraction.summary,
        fullText: extraction.fullText,
        structuredData: extraction.structuredData,
      }).toEqual({
        summary: "A phone screenshot",
        fullText: "Battery 81%",
        structuredData: { headers: ["Setting"], rows: [["Wi-Fi", "On"]], Sheet1: { total: 2 } },
      })
    })
  })

  describe("searchWithExtractions", () => {
    test("finds attachment by filename match", async () => {
      const localStreamId = streamId()
      const attId = attachmentId()

      await withTestTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: localStreamId,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })

        await AttachmentRepository.insert(client, {
          id: attId,
          workspaceId: testWorkspaceId,
          streamId: localStreamId,
          uploadedBy: testUserId,
          filename: "quarterly-report-2026.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          storagePath: "/test/path",
        })

        const results = await AttachmentRepository.searchWithExtractions(client, {
          workspaceId: testWorkspaceId,
          streamIds: [localStreamId],
          query: "quarterly",
        })

        expect(results).toMatchObject([{ id: attId, filename: "quarterly-report-2026.pdf", extraction: null }])
      })
    })

    test("only searches within specified streams", async () => {
      const stream1Id = streamId()
      const stream2Id = streamId()
      const att1Id = attachmentId()
      const att2Id = attachmentId()

      await withTestTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: stream1Id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })

        await StreamRepository.insert(client, {
          id: stream2Id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })

        await AttachmentRepository.insert(client, {
          id: att1Id,
          workspaceId: testWorkspaceId,
          streamId: stream1Id,
          uploadedBy: testUserId,
          filename: "secret-doc.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          storagePath: "/test/secret1",
        })

        await AttachmentRepository.insert(client, {
          id: att2Id,
          workspaceId: testWorkspaceId,
          streamId: stream2Id,
          uploadedBy: testUserId,
          filename: "secret-file.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          storagePath: "/test/secret2",
        })

        const results = await AttachmentRepository.searchWithExtractions(client, {
          workspaceId: testWorkspaceId,
          streamIds: [stream1Id],
          query: "secret",
        })

        expect(results.length).toBe(1)
        expect(results[0].id).toBe(att1Id)
      })
    })
  })

  test("should leave a deleted message's file out of both searches unless a live message reuses it", async () => {
    await withTestTransaction(pool, async (client) => {
      const memberId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      const room = streamId()
      await StreamRepository.insert(client, {
        id: room,
        workspaceId: testWorkspaceId,
        type: "channel",
        visibility: "public",
        companionMode: "off",
        createdBy: memberId,
      })
      const share = async (sequence: bigint) => {
        const message = messageId()
        const file = attachmentId()
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: message,
          streamId: room,
          sequence,
          authorId: memberId,
          authorType: "user",
          ...testMessageContent("a file"),
        })
        await AttachmentRepository.insert(client, {
          id: file,
          workspaceId: testWorkspaceId,
          streamId: room,
          uploadedBy: memberId,
          filename: "budget.txt",
          mimeType: "text/plain",
          sizeBytes: 1,
          storagePath: `/test/${file}`,
          safetyStatus: "clean",
        })
        await AttachmentRepository.attachToMessage(client, testWorkspaceId, [file], message, room)
        await AttachmentExtractionRepository.insert(client, {
          id: extractionId(),
          attachmentId: file,
          workspaceId: testWorkspaceId,
          contentType: "document",
          summary: "A budget",
        })
        return { message, file }
      }
      const kept = await share(1n)
      const deleted = await share(2n)
      const reused = await share(3n)
      await AttachmentReferenceRepository.insertMany(client, [
        {
          id: attachmentReferenceId(),
          workspaceId: testWorkspaceId,
          attachmentId: reused.file,
          messageId: kept.message,
          streamId: room,
        },
      ])
      await MessageRepository.softDelete(client, testWorkspaceId, deleted.message)
      await MessageRepository.softDelete(client, testWorkspaceId, reused.message)

      const scope = { workspaceId: testWorkspaceId, streamIds: [room] }
      const found = [
        await AttachmentRepository.search(client, { ...scope, userId: memberId, limit: 10 }),
        await AttachmentRepository.searchWithExtractions(client, { ...scope, query: "budget" }),
        await AttachmentRepository.searchWithExtractions(client, { ...scope, contentTypes: ["document"] }),
      ]

      const visible = [kept.file, reused.file].sort()
      expect(found.map((rows) => rows.map((row) => row.id).sort())).toEqual([visible, visible, visible])
    })
  })

  describe("deleteIfUnbound", () => {
    const insertUpload = (client: Parameters<typeof AttachmentRepository.insert>[0], id: string) =>
      AttachmentRepository.insert(client, {
        id,
        workspaceId: testWorkspaceId,
        uploadedBy: testUserId,
        filename: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 512,
        storagePath: `/test/${id}`,
        safetyStatus: "clean",
      })

    test("should keep a file a doc holds and delete one nothing holds", async () => {
      const held = attachmentId()
      const free = attachmentId()

      const result = await withTestTransaction(pool, async (client) => {
        await insertUpload(client, held)
        await insertUpload(client, free)
        await AttachmentRepository.attachToStream(client, testWorkspaceId, [held], testStreamId, testUserId)
        return {
          held: await AttachmentRepository.deleteIfUnbound(client, testWorkspaceId, held),
          free: await AttachmentRepository.deleteIfUnbound(client, testWorkspaceId, free),
          heldRow: (await AttachmentRepository.findById(client, testWorkspaceId, held))?.streamId,
          freeRow: await AttachmentRepository.findById(client, testWorkspaceId, free),
        }
      })

      expect(result).toEqual({ held: null, free: `/test/${free}`, heldRow: testStreamId, freeRow: null })
    })
  })

  describe("attachToStream", () => {
    test("should leave another user's unbound upload unclaimed when attachToStream names it", async () => {
      const own = attachmentId()
      const foreign = attachmentId()
      const otherUserId = userId()

      const result = await withTestTransaction(pool, async (client) => {
        await addTestMember(client, testWorkspaceId, otherUserId)
        for (const [id, uploadedBy] of [
          [own, testUserId],
          [foreign, otherUserId],
        ]) {
          await AttachmentRepository.insert(client, {
            id,
            workspaceId: testWorkspaceId,
            uploadedBy,
            filename: "diagram.png",
            mimeType: "image/png",
            sizeBytes: 512,
            storagePath: `/test/${id}`,
            safetyStatus: "clean",
          })
        }
        const claimed = await AttachmentRepository.attachToStream(
          client,
          testWorkspaceId,
          [own, foreign],
          testStreamId,
          testUserId
        )
        return {
          claimed,
          own: (await AttachmentRepository.findById(client, testWorkspaceId, own))?.streamId,
          foreign: (await AttachmentRepository.findById(client, testWorkspaceId, foreign))?.streamId,
        }
      })

      expect(result).toEqual({ claimed: 1, own: testStreamId, foreign: null })
    })
  })
})
