import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { DecisionsAvailability } from "@threahq/agent-runtime"
import { runMigrations } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { StubQueryExpander, StubReranker, StubSearchRefiner, type WireMemoSearchResult } from "@threahq/memory"
import type { IngestOpResult } from "@threahq/types"
import { MEMORY_SERVICE_MIGRATION_DIRS } from "../../src/db/migrations"
import { createAIParts } from "../../src/main-deps"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { createTestDatabase } from "../database"
import { author, container, members, message } from "../ingest-ops"

const ADA = "U0SYNTHA1"
const PUBLIC = "C0SYNTH01"
const LUNA = { modelId: "openai:gpt-6-luna" }
const MEMO_TITLE = "Synthetic launch week"
const launch = message(PUBLIC, 10, ADA, "Synthetic launch moves to the second week of March")

const respond = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

/** What the model answers for each structured-output schema the engine sends, told apart by the schema's fields. */
function answerFor(fields: string[]): unknown {
  if (fields.includes("assignments")) {
    return {
      assignments: [{ conversationId: null, isPrimary: true }],
      newConversationTopic: "Synthetic launch",
      newConversationSummary: "When the synthetic launch happens",
      reassignments: null,
      completenessUpdates: null,
      confidence: 1,
    }
  }
  if (fields.includes("isKnowledgeWorthy")) {
    return { isKnowledgeWorthy: true, shouldReviseExisting: null, revisionReason: null, confidence: 1 }
  }
  if (fields.includes("memos")) {
    return {
      memos: [
        {
          title: MEMO_TITLE,
          abstract: "The synthetic launch is in the second week of March.",
          knowledgeType: "decision",
          keyPoints: [],
          tags: [],
          sourceMessageIds: [],
          supersedesMemoIds: null,
          ownerUserId: null,
          dueAt: null,
        },
      ],
      retiresMemoIds: null,
    }
  }
  if (fields[0] === "c0") return Object.fromEntries(fields.map((field) => [field, 3]))
  throw new Error(`No synthetic answer for a schema with fields ${fields.join(", ")}`)
}

const realFetch = globalThis.fetch

/**
 * OpenAI's chat and embedding endpoints, recording each provider URL and, per chat call, the schema field that names
 * its task. Calls to the service under test go through; any other host gets a 404.
 */
function fakeOpenAI(record: { urls: string[]; tasks: string[] }) {
  return spyOn(globalThis, "fetch").mockImplementation((async (
    input: Parameters<typeof fetch>[0],
    init: Parameters<typeof fetch>[1]
  ) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith("http://127.0.0.1")) return realFetch(input, init)
    record.urls.push(url)
    const body = JSON.parse(String(init?.body))
    if (url === "https://api.openai.com/v1/embeddings") {
      const values: string[] = Array.isArray(body.input) ? body.input : [body.input]
      return respond({
        object: "list",
        data: values.map((_, index) => ({ object: "embedding", index, embedding: new Array(1536).fill(0.01) })),
        model: "text-embedding-3-small",
        usage: { prompt_tokens: 10, total_tokens: 10 },
      })
    }
    if (url === "https://api.openai.com/v1/chat/completions") {
      const fields = Object.keys(body.response_format?.json_schema?.schema?.properties ?? {})
      record.tasks.push(fields[0] ?? "none")
      return respond({
        id: "chatcmpl_synthetic",
        object: "chat.completion",
        created: 0,
        model: "gpt-6-luna",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(answerFor(fields)) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } },
      })
    }
    return new Response("not a synthetic endpoint", { status: 404 })
  }) as unknown as typeof globalThis.fetch)
}

const recordIdOf = (result: IngestOpResult | undefined) => (result?.status === "applied" ? result.recordId : null)

describe("a deployment on an OpenAI key alone, with a language model on the decisions path", () => {
  let spendDb: TestDatabase
  let app: MemoryTestApp
  let fetchSpy: ReturnType<typeof fakeOpenAI>
  // A decision-model call on a language model fails before any request and falls back to the language twin, so only
  // the failure it records shows that one was attempted.
  const decisionsFailures = spyOn(DecisionsAvailability.prototype, "recordFailure")
  const record = { urls: [] as string[], tasks: [] as string[] }
  let workspaceId: string
  let adaKey: string

  beforeAll(async () => {
    spendDb = await createTestDatabase("openai_only_spend")
    await runMigrations(spendDb.pool, MEMORY_SERVICE_MIGRATION_DIRS)
    const parts = await createAIParts(
      {
        useStubAI: false,
        openaiApiKey: "synthetic-openai-key-never-sent",
        modelOverrides: {
          "boundary-extraction": LUNA,
          "memo:classifier": LUNA,
          "memo:memorizer": LUNA,
          "memo:reranker": LUNA,
          "search:expansion": LUNA,
          "search:refine": LUNA,
          decisions: LUNA,
          embedding: { modelId: "openai:text-embedding-3-small" },
        },
        dailyBudgetMicroUsd: null,
      },
      spendDb.pool
    )
    fetchSpy = fakeOpenAI(record)
    app = await startMemoryTestApp("openai_only", {
      ai: {
        ...parts,
        reranker: new StubReranker(),
        queryExpander: new StubQueryExpander(),
        searchRefiner: new StubSearchRefiner(),
      },
    })
    let integrationKey: string
    ;({ workspaceId, integrationKey } = await app.createWorkspace())
    const { body } = await app.ingest(integrationKey, [
      author(ADA, "Synthetic Ada"),
      container(PUBLIC, "public", { name: "general" }),
      members(PUBLIC, [ADA]),
      launch,
    ])
    await app.memory.drain()
    adaKey = await app.personalKeyFor(workspaceId, recordIdOf(body.results[0])!)
  })

  afterAll(async () => {
    fetchSpy?.mockRestore()
    decisionsFailures.mockRestore()
    await app?.stop()
    await spendDb?.cleanup()
  })

  test("extraction, classification, memorizing, recall scoring and message scoring all run on OpenAI", async () => {
    const tasksBeforeQueries = new Set(record.tasks)
    const recalled = await app.query<{ data: WireMemoSearchResult["memo"][]; outcome: string }>(
      adaKey,
      "POST",
      workspaceId,
      "/memos/recall",
      { query: "when is the synthetic launch?" }
    )
    const searched = await app.query<{ results: Array<{ content: string }> }>(adaKey, "POST", workspaceId, "/search", {
      query: "synthetic launch",
    })

    expect({
      recallOutcome: recalled.body.outcome,
      recalled: recalled.body.data.map((memo) => memo.title),
      searched: searched.body.results.map((result) => result.content),
      pipelineTasks: [...tasksBeforeQueries].toSorted(),
      scoringCalls: record.tasks.filter((task) => task === "c0").length,
      endpoints: [...new Set(record.urls)].toSorted(),
      decisionsFailures: decisionsFailures.mock.calls.length,
    }).toEqual({
      recallOutcome: "recalled",
      recalled: [MEMO_TITLE],
      searched: [launch.markdown],
      pipelineTasks: ["assignments", "isKnowledgeWorthy", "memos"],
      scoringCalls: 2,
      endpoints: ["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/embeddings"],
      decisionsFailures: 0,
    })
  })
})
