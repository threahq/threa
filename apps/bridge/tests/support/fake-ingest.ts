import type { IngestOp, IngestOpResult, IngestRejectionCode } from "@threahq/types"
import type { VouchRequest } from "../../src/target/target"

export const FAKE_INTEGRATION_KEY = "mem_ik_synthetic-integration-key"
/** The public origin the fake's vouch answers name in `finishUrl`, unless a test scripts another answer. */
export const FAKE_MEMORY_PUBLIC_URL = "https://memory.synthetic.example"
export const FAKE_FINISH_URL = `${FAKE_MEMORY_PUBLIC_URL}/connect/finish?nonce=synthetic-finish-nonce`

interface Rejection {
  match: (op: IngestOp) => boolean
  /** null answers `stale`. */
  code: IngestRejectionCode | null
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
  /** Answers `stale` for ops matching `match`, `times` times (every time when omitted). */
  stale: (match: (op: IngestOp) => boolean, times?: number) => void
  /** Records memory no longer has, as after a purge: ops naming them are applied to no record. */
  forget: (externalIds: string[]) => void
  /** The off list's answer from now on; empty until set. */
  setOffList: (externalIds: string[]) => void
  /** Answers the next off-list request with `status` and no list. */
  failNextOffList: (status: number) => void
  /** Forgets recorded batches and vouches, scripted answers, rejection rules and the off list. */
  reset: () => void
  stop: () => Promise<void>
}

/**
 * A real HTTP server on an ephemeral port standing in for the memory service's ingest routes. It applies nothing: each
 * op is `applied` unless a rejection rule matches it, to a synthetic record unless its external id was forgotten, and
 * each vouch succeeds unless an answer is scripted.
 */
export function startFakeIngest(): FakeIngest {
  const batches: IngestOp[][] = []
  const vouches: FakeIngest["vouches"] = []
  const answers: Array<{ status: number; body: unknown }> = []
  const vouchAnswers: Array<{ status: number; body: unknown }> = []
  const rejections: Rejection[] = []
  const forgotten = new Set<string>()
  let offList: string[] = []
  const offListFailures: number[] = []
  const scripted = (answer: { status: number; body: unknown }) =>
    Response.json(answer.body ?? { error: "scripted" }, { status: answer.status })

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname
      const route = `${request.method} ${path}`
      const known =
        route === "POST /api/ingest/v1/batch" ||
        route === "POST /api/ingest/v1/vouch" ||
        route === "GET /api/ingest/v1/containers/off"
      if (!known) {
        return Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404 })
      }
      if (request.headers.get("authorization") !== `Bearer ${FAKE_INTEGRATION_KEY}`) {
        return Response.json({ error: "Invalid key", code: "INVALID_API_KEY" }, { status: 401 })
      }
      if (path === "/api/ingest/v1/containers/off") {
        const failure = offListFailures.shift()
        return failure ? scripted({ status: failure, body: null }) : Response.json({ externalIds: offList })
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
        if (!rejection) {
          const known = "externalId" in op && !forgotten.has(op.externalId)
          return { index, status: "applied", recordId: known ? `rec_synthetic_${op.externalId}` : null }
        }
        rejection.remaining -= 1
        return rejection.code === null
          ? { index, status: "stale" }
          : { index, status: "rejected", code: rejection.code }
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
    stale: (match, times = Number.POSITIVE_INFINITY) => rejections.push({ match, code: null, remaining: times }),
    forget: (externalIds) => {
      for (const externalId of externalIds) forgotten.add(externalId)
    },
    setOffList: (externalIds) => {
      offList = externalIds
    },
    failNextOffList: (status) => offListFailures.push(status),
    reset: () => {
      batches.length = 0
      vouches.length = 0
      answers.length = 0
      vouchAnswers.length = 0
      rejections.length = 0
      forgotten.clear()
      offList = []
      offListFailures.length = 0
    },
    stop: async () => {
      await server.stop(true)
    },
  }
}
