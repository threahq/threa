import type { IngestOp, IngestOpResult, IngestRejectionCode } from "@threahq/types"
import type { VouchRequest } from "../../src/target/target"

export const FAKE_INTEGRATION_KEY = "mem_ik_synthetic-integration-key"
/** The public origin the fake's vouch answers name in `finishUrl`, unless a test scripts another answer. */
export const FAKE_MEMORY_PUBLIC_URL = "https://memory.synthetic.example"
export const FAKE_FINISH_URL = `${FAKE_MEMORY_PUBLIC_URL}/connect/finish?nonce=synthetic-finish-nonce`

interface Rejection {
  match: (op: IngestOp) => boolean
  code: IngestRejectionCode
  remaining: number
}

export interface FakeIngest {
  baseUrl: string
  /** Every batch that reached the ingest route with the right key, in arrival order, answered or not. */
  batches: IngestOp[][]
  /** Every vouch that reached the vouch route with the right key, with how many batches had arrived before it. */
  vouches: Array<{ request: VouchRequest; batchesBefore: number }>
  /** Answers the next batch with `status` and `body`, ahead of the normal answer; first in, first out. */
  answerNext: (status: number, body?: unknown) => void
  /** Answers the next vouch with `status` and `body`, ahead of the normal `{ finishUrl: FAKE_FINISH_URL }`. */
  answerNextVouch: (status: number, body?: unknown) => void
  /** Answers `rejected` with `code` for ops matching `match`, `times` times (every time when omitted). */
  reject: (match: (op: IngestOp) => boolean, code: IngestRejectionCode, times?: number) => void
  /** Forgets recorded batches and vouches, scripted answers and rejection rules. */
  reset: () => void
  stop: () => Promise<void>
}

/**
 * A real HTTP server on an ephemeral port standing in for the memory service's ingest routes. It applies nothing: each
 * op is `applied` unless a rejection rule matches it, and each vouch succeeds unless an answer is scripted.
 */
export function startFakeIngest(): FakeIngest {
  const batches: IngestOp[][] = []
  const vouches: FakeIngest["vouches"] = []
  const answers: Array<{ status: number; body: unknown }> = []
  const vouchAnswers: Array<{ status: number; body: unknown }> = []
  const rejections: Rejection[] = []
  const scripted = (answer: { status: number; body: unknown }) =>
    Response.json(answer.body ?? { error: "scripted" }, { status: answer.status })

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname
      const known = path === "/api/ingest/v1/batch" || path === "/api/ingest/v1/vouch"
      if (!known || request.method !== "POST") {
        return Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404 })
      }
      if (request.headers.get("authorization") !== `Bearer ${FAKE_INTEGRATION_KEY}`) {
        return Response.json({ error: "Invalid key", code: "INVALID_API_KEY" }, { status: 401 })
      }
      if (path === "/api/ingest/v1/vouch") {
        vouches.push({ request: (await request.json()) as VouchRequest, batchesBefore: batches.length })
        const answer = vouchAnswers.shift()
        return answer ? scripted(answer) : Response.json({ finishUrl: FAKE_FINISH_URL })
      }
      const { ops } = (await request.json()) as { ops: IngestOp[] }
      batches.push(ops)

      const answer = answers.shift()
      if (answer) return scripted(answer)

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
    vouches,
    answerNext: (status, body) => answers.push({ status, body }),
    answerNextVouch: (status, body) => vouchAnswers.push({ status, body }),
    reject: (match, code, times = Number.POSITIVE_INFINITY) => rejections.push({ match, code, remaining: times }),
    reset: () => {
      batches.length = 0
      vouches.length = 0
      answers.length = 0
      vouchAnswers.length = 0
      rejections.length = 0
    },
    stop: async () => {
      await server.stop(true)
    },
  }
}
