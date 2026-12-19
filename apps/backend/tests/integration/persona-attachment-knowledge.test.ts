import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { OpenRouterPriceCatalog } from "@threahq/agent-runtime"
import { AttachmentSafetyStatuses, PERSONA_ATTACHMENT_MAX_COUNT, StreamTypes } from "@threahq/types"
import { sql } from "../../src/db"
import { attachmentId, extractionId, personaId, workspaceId as newWorkspaceId, userId } from "../../src/lib/id"
import { PersonaAttachmentRepository } from "../../src/features/agents/persona-attachment-repository"
import { PersonaConfigService } from "../../src/features/agents/persona-config-service"
import { PersonaRepository } from "../../src/features/agents/persona-repository"
import { AttachmentService, AttachmentExtractionRepository } from "../../src/features/attachments"
import {
  buildSystemPrompt,
  joinSystemPrompt,
  type SystemPromptInputs,
} from "../../src/features/agents/companion/prompt/system-prompt"
import type { Persona } from "../../src/features/agents/persona-repository"
import type { StreamContext } from "../../src/features/agents/context-builder"
import { setupTestDatabase, withTestTransaction, withTransaction } from "./setup"

const buildPrompt = (inputs: SystemPromptInputs) => joinSystemPrompt(buildSystemPrompt(inputs))

const persona: Persona = {
  id: "persona_test",
  workspaceId: "ws_test",
  slug: "custom-helper",
  name: "Custom Helper",
  description: null,
  avatarEmoji: null,
  avatarUrl: null,
  systemPrompt: "Base system prompt",
  model: "openai/gpt-5.4",
  escalationModel: null,
  temperature: 0.2,
  maxTokens: 1000,
  enabledTools: null,
  tonePreset: null,
  brevityPreset: null,
  tonePrompt: null,
  brevityPrompt: null,
  managedBy: "workspace",
  ownerUserId: null,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
}

const scratchpadContext: StreamContext = {
  streamType: StreamTypes.SCRATCHPAD,
  streamInfo: { id: "stream_test", name: "Ideas", description: null, slug: null },
  conversationHistory: [],
}

let pool: Pool

beforeAll(async () => {
  pool = await setupTestDatabase()
})

afterAll(async () => {
  await pool.end()
})

describe("persona context attachments → dispatch prompt (integration)", () => {
  test("the real join feeds the ## Knowledge block with the filename and extracted full text", async () => {
    await withTestTransaction(pool, async (client) => {
      const workspaceId = newWorkspaceId()
      const personaRowId = personaId()
      const creator = userId()

      const runbookId = attachmentId()
      const pendingId = attachmentId()
      const runbookText = "STEP 1: rotate the key. STEP 2: redeploy. STEP 3: verify the health check."

      for (const [id, filename] of [
        [runbookId, "runbook.md"],
        [pendingId, "draft-notes.txt"],
      ] as const) {
        await client.query(sql`
          INSERT INTO attachments (
            id, workspace_id, stream_id, message_id, filename, mime_type, size_bytes,
            storage_provider, storage_path, processing_status, uploaded_by
          ) VALUES (
            ${id}, ${workspaceId}, NULL, NULL, ${filename}, 'text/markdown', 512,
            's3', ${`personas/${personaRowId}/${id}`}, 'completed', ${creator}
          )
        `)
      }

      const bindRunbook = await PersonaAttachmentRepository.insertBinding(client, {
        attachmentId: runbookId,
        workspaceId,
        personaId: personaRowId,
        createdBy: creator,
        maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
      })
      expect(bindRunbook).not.toBeNull()
      expect(bindRunbook!.position).toBe(0)

      const bindPending = await PersonaAttachmentRepository.insertBinding(client, {
        attachmentId: pendingId,
        workspaceId,
        personaId: personaRowId,
        createdBy: creator,
        maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
      })
      expect(bindPending!.position).toBe(1)

      await client.query(sql`
        INSERT INTO attachment_extractions (id, attachment_id, workspace_id, content_type, summary, full_text)
        VALUES (${extractionId()}, ${runbookId}, ${workspaceId}, 'document', 'A short runbook.', ${runbookText})
      `)

      const knowledge = await PersonaAttachmentRepository.listForPersonaWithContent(client, workspaceId, personaRowId)
      expect(knowledge.map((k) => k.filename)).toEqual(["runbook.md", "draft-notes.txt"])
      expect(knowledge[0]!.fullText).toBe(runbookText)

      const prompt = buildPrompt({
        persona,
        context: scratchpadContext,
        scratchpadCustomPrompt: null,
        rollingConversationSummary: null,
        tools: [],
        conversationTopic: null,
        spawnedFromContext: null,
        followUp: null,
        previousSessions: null,
        streamBrief: null,
        personaKnowledge: knowledge,
      })

      expect(prompt).toContain("## Knowledge")
      expect(prompt).toContain("### runbook.md")
      expect(prompt).toContain(runbookText)
      expect(prompt).toContain("### draft-notes.txt")
      expect(prompt).toContain("(processing — content not yet available)")
      expect(prompt.indexOf("### runbook.md")).toBeLessThan(prompt.indexOf("### draft-notes.txt"))
      expect(prompt.indexOf("Base system prompt")).toBeLessThan(prompt.indexOf("## Knowledge"))
      expect(prompt.indexOf("## Knowledge")).toBeLessThan(prompt.indexOf("## Context"))
    })
  })
})

async function insertAttachmentRow(
  db: Parameters<typeof PersonaAttachmentRepository.insertBinding>[0],
  params: { id: string; workspaceId: string; personaId: string; uploadedBy: string; filename?: string }
): Promise<void> {
  await db.query(sql`
    INSERT INTO attachments (
      id, workspace_id, stream_id, message_id, filename, mime_type, size_bytes,
      storage_provider, storage_path, processing_status, uploaded_by
    ) VALUES (
      ${params.id}, ${params.workspaceId}, NULL, NULL, ${params.filename ?? "file.md"}, 'text/markdown', 128,
      's3', ${`personas/${params.personaId}/${params.id}`}, 'completed', ${params.uploadedBy}
    )
  `)
}

describe("persona_attachments binding invariants (integration)", () => {
  test("concurrency: two adds at the cap boundary → exactly one binds, positions stay unique/dense", async () => {
    const workspaceId = newWorkspaceId()
    const personaRowId = personaId()
    const creator = userId()
    const seededId = attachmentId()
    const contenderA = attachmentId()
    const contenderB = attachmentId()

    try {
      await withTransaction(pool, async (client) => {
        await PersonaAttachmentRepository.insertBinding(client, {
          attachmentId: seededId,
          workspaceId,
          personaId: personaRowId,
          createdBy: creator,
          maxCount: 2,
        })
      })

      const [a, b] = await Promise.all([
        withTransaction(pool, (client) =>
          PersonaAttachmentRepository.insertBinding(client, {
            attachmentId: contenderA,
            workspaceId,
            personaId: personaRowId,
            createdBy: creator,
            maxCount: 2,
          })
        ),
        withTransaction(pool, (client) =>
          PersonaAttachmentRepository.insertBinding(client, {
            attachmentId: contenderB,
            workspaceId,
            personaId: personaRowId,
            createdBy: creator,
            maxCount: 2,
          })
        ),
      ])

      const winners = [a, b].filter((binding) => binding !== null)
      expect(winners).toHaveLength(1)

      const rows = await pool.query<{ position: number }>(sql`
        SELECT position FROM persona_attachments
        WHERE workspace_id = ${workspaceId} AND persona_id = ${personaRowId}
        ORDER BY position ASC
      `)
      expect(rows.rows.map((row) => row.position)).toEqual([0, 1])
    } finally {
      await pool.query(sql`DELETE FROM persona_attachments WHERE workspace_id = ${workspaceId}`)
    }
  })

  test("cross-workspace isolation: identical persona id in two workspaces reads only its own rows", async () => {
    await withTestTransaction(pool, async (client) => {
      const wsA = newWorkspaceId()
      const wsB = newWorkspaceId()
      const sharedPersonaId = personaId()
      const creator = userId()
      const attA = attachmentId()
      const attB = attachmentId()

      for (const [ws, att, filename] of [
        [wsA, attA, "a.md"],
        [wsB, attB, "b.md"],
      ] as const) {
        await insertAttachmentRow(client, {
          id: att,
          workspaceId: ws,
          personaId: sharedPersonaId,
          uploadedBy: creator,
          filename,
        })
        await PersonaAttachmentRepository.insertBinding(client, {
          attachmentId: att,
          workspaceId: ws,
          personaId: sharedPersonaId,
          createdBy: creator,
          maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
        })
        await client.query(sql`
          INSERT INTO attachment_extractions (id, attachment_id, workspace_id, content_type, summary, full_text)
          VALUES (${extractionId()}, ${att}, ${ws}, 'document', 'S', 'FULL')
        `)
      }

      const listA = await PersonaAttachmentRepository.listForPersona(client, wsA, sharedPersonaId)
      const listB = await PersonaAttachmentRepository.listForPersona(client, wsB, sharedPersonaId)
      expect(listA.map((row) => row.attachmentId)).toEqual([attA])
      expect(listB.map((row) => row.attachmentId)).toEqual([attB])

      const contentA = await PersonaAttachmentRepository.listForPersonaWithContent(client, wsA, sharedPersonaId)
      expect(contentA.map((row) => row.filename)).toEqual(["a.md"])
    })
  })
})

describe("PersonaConfigService.attachFromExisting → copy-on-attach (integration)", () => {
  function inMemoryStorage() {
    const copied: Array<{ src: string; dest: string }> = []
    const deleted: string[] = []
    const storage = {
      copyObject: async (src: string, dest: string) => {
        copied.push({ src, dest })
      },
      delete: async (key: string) => {
        deleted.push(key)
      },
      getObjectSize: async () => 0,
      getObjectStat: async () => ({ sizeBytes: 0, etag: "stub" }),
      getSignedDownloadUrl: async () => "https://example.test/x",
      getObject: async () => Buffer.from(""),
      getObjectRange: async () => Buffer.from(""),
      getObjectStream: async () => Buffer.from("") as never,
      getObjectContent: async () => ({ stream: Buffer.from("") as never }),
      putObject: async () => {},
    } as never
    return { storage, copied, deleted }
  }

  function makeService(pool: Pool, storage: never) {
    const attachmentService = new AttachmentService(pool, storage, {
      scan: async () => ({ status: AttachmentSafetyStatuses.CLEAN }),
    } as never)
    const service = new PersonaConfigService({
      pool,
      streamService: { tryAccess: async () => null } as never,
      modelRegistry: {} as never,
      attachmentService,
      loadGovernedModels: async () => [],
      aiResidency: { isPinned: async () => false },
      routesFor: (model: string) => [`openrouter:${model}`],
      loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      priceCatalog: new OpenRouterPriceCatalog(),
    })
    return { service, attachmentService }
  }

  test("copies bytes + extraction under the persona; the copy is independent of the source", async () => {
    const workspaceId = newWorkspaceId()
    const caller = userId()
    const sourceId = attachmentId()
    const sourceText = "RUNBOOK: 1) rotate key 2) redeploy 3) verify health"
    const embeddingLiteral = `[${Array(1536).fill(0.0123).join(",")}]`

    const { storage, copied } = inMemoryStorage()
    const { service, attachmentService } = makeService(pool, storage)

    try {
      const personaRow = await withTransaction(pool, (client) =>
        PersonaRepository.insertWorkspacePersona(client, {
          workspaceId,
          slug: `helper-${sourceId.slice(-6)}`,
          config: {
            name: "Helper",
            description: null,
            avatarEmoji: null,
            systemPrompt: "Base system prompt",
            model: "openai/gpt-5.4",
            escalationModel: null,
            temperature: null,
            maxTokens: null,
            enabledTools: [],
            tonePrompt: null,
            brevityPrompt: null,
          },
        })
      )

      await pool.query(sql`
        INSERT INTO attachments (
          id, workspace_id, stream_id, message_id, filename, mime_type, size_bytes,
          storage_provider, storage_path, processing_status, safety_status, uploaded_by
        ) VALUES (
          ${sourceId}, ${workspaceId}, NULL, NULL, 'runbook.md', 'text/markdown', 512,
          's3', ${`${workspaceId}/${sourceId}/runbook.md`}, 'completed', 'clean', ${caller}
        )
      `)
      await pool.query(sql`
        INSERT INTO attachment_extractions (
          id, attachment_id, workspace_id, content_type, summary, full_text, summary_embedding
        ) VALUES (
          ${extractionId()}, ${sourceId}, ${workspaceId}, 'document', 'A short runbook.', ${sourceText},
          ${embeddingLiteral}::vector
        )
      `)

      const item = await service.attachFromExisting(
        workspaceId,
        personaRow.id,
        { userId: caller, isAdmin: true },
        sourceId
      )

      expect(item.processingStatus).toBe("ready")
      expect(item.contextMode).toBe("full")
      expect(item.id).not.toBe(sourceId)
      const copyId = item.id

      expect(copied).toHaveLength(1)
      expect(copied[0]!.src).toBe(`${workspaceId}/${sourceId}/runbook.md`)
      expect(copied[0]!.dest).toBe(`${workspaceId}/${copyId}/runbook.md`)

      const copyRow = await pool.query<{
        uploaded_by: string
        stream_id: string | null
        message_id: string | null
        safety_status: string
      }>(sql`SELECT uploaded_by, stream_id, message_id, safety_status FROM attachments WHERE id = ${copyId}`)
      expect(copyRow.rows[0]).toMatchObject({
        uploaded_by: caller,
        stream_id: null,
        message_id: null,
        safety_status: "clean",
      })

      const copyExtraction = await AttachmentExtractionRepository.findByAttachmentId(pool, workspaceId, copyId)
      expect(copyExtraction?.fullText).toBe(sourceText)
      expect(copyExtraction?.hasSummaryEmbedding).toBe(true)

      const knowledge = await PersonaAttachmentRepository.listForPersonaWithContent(pool, workspaceId, personaRow.id)
      const prompt = buildPrompt({
        persona: { ...persona, id: personaRow.id, workspaceId, systemPrompt: "Base system prompt" },
        context: scratchpadContext,
        scratchpadCustomPrompt: null,
        rollingConversationSummary: null,
        tools: [],
        conversationTopic: null,
        spawnedFromContext: null,
        followUp: null,
        previousSessions: null,
        streamBrief: null,
        personaKnowledge: knowledge,
      })
      expect(prompt).toContain("## Knowledge")
      expect(prompt).toContain("### runbook.md")
      expect(prompt).toContain(sourceText)

      const sourceDeleted = await attachmentService.delete(workspaceId, sourceId)
      expect(sourceDeleted).toBe(true)
      const sourceGone = await pool.query(sql`SELECT 1 FROM attachments WHERE id = ${sourceId}`)
      expect(sourceGone.rows).toHaveLength(0)

      const survivingExtraction = await AttachmentExtractionRepository.findByAttachmentId(pool, workspaceId, copyId)
      expect(survivingExtraction?.fullText).toBe(sourceText)
      const survivingKnowledge = await PersonaAttachmentRepository.listForPersonaWithContent(
        pool,
        workspaceId,
        personaRow.id
      )
      expect(survivingKnowledge.map((k) => k.fullText)).toEqual([sourceText])
    } finally {
      await pool.query(sql`DELETE FROM persona_attachments WHERE workspace_id = ${workspaceId}`)
      await pool.query(sql`DELETE FROM attachment_extractions WHERE workspace_id = ${workspaceId}`)
      await pool.query(sql`DELETE FROM attachments WHERE workspace_id = ${workspaceId}`)
      await pool.query(sql`DELETE FROM personas WHERE workspace_id = ${workspaceId}`)
    }
  })
})
