import type { IngestOp, IngestOpResult, IngestRejectionCode } from "@threahq/types"

export const FAKE_INTEGRATION_KEY = "mem_ik_synthetic-integration-key"

interface Rejection {
  match: (op: IngestOp) => boolean
  code: IngestRejectionCode
  remaining: number
}

export interface FakeIngest {
  baseUrl: string
  /** Every batch that reached the ingest route with the right key, in arrival order, answered or not. */
  batches: IngestOp[][]
  /** Answers the next batch with `status` and `body`, ahead of the normal answer; first in, first out. */
  answerNext: (status: number, body?: unknown) => void
  /** Answers `rejected` with `code` for ops matching `match`, `times` times (every time when omitted). */
  reject: (match: (op: IngestOp) => boolean, code: IngestRejectionCode, times?: number) => void
  /** Forgets recorded batches, scripted answers and rejection rules. */
  reset: () => void
  stop: () => Promise<void>
}

/**
 * A real HTTP server on an ephemeral port standing in for the memory service's ingest route. It applies nothing: each
 * op is `applied` unless a rejection rule matches it.
 */
export function startFakeIngest(): FakeIngest {
  const batches: IngestOp[][] = []
  const answers: Array<{ status: number; body: unknown }> = []
  const rejections: Rejection[] = []

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (new URL(request.url).pathname !== "/api/ingest/v1/batch" || request.method !== "POST") {
        return Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404 })
      }
      if (request.headers.get("authorization") !== `Bearer ${FAKE_INTEGRATION_KEY}`) {
        return Response.json({ error: "Invalid key", code: "INVALID_API_KEY" }, { status: 401 })
      }
      const { ops } = (await request.json()) as { ops: IngestOp[] }
      batches.push(ops)

      const answer = answers.shift()
      if (answer) return Response.json(answer.body ?? { error: "scripted" }, { status: answer.status })

      const results = ops.map((op, index): IngestOpResult => {
        const rejection = rejections.find((rule) => rule.remaining > 0 && rule.match(op))
        if (!rejection) return { index, status: "applied", recordId: null }
        rejection.remaining -= 1
        return { index, status: "rejected", code: rejection.code }
      })
      return Response.json({ results })
    },
  })

  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    batches,
    answerNext: (status, body) => answers.push({ status, body }),
    reject: (match, code, times = Number.POSITIVE_INFINITY) => rejections.push({ match, code, remaining: times }),
    reset: () => {
      batches.length = 0
      answers.length = 0
      rejections.length = 0
    },
    stop: async () => {
      await server.stop(true)
    },
  }
}
