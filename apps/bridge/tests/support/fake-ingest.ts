import type { IngestOp, IngestOpResult, IngestRejectionCode } from "@threahq/types"
import type { VouchRequest } from "../../src/target/target"

export const FAKE_INTEGRATION_KEY = "mem_ik_synthetic-integration-key"
export const FAKE_MEMORY_PUBLIC_URL = "https://memory.synthetic.example"
export const FAKE_FINISH_URL = `${FAKE_MEMORY_PUBLIC_URL}/connect/finish?nonce=synthetic-finish-nonce`

interface Rejection {
  match: (op: IngestOp) => boolean
  code: IngestRejectionCode | null
  remaining: number
}

export interface FakeIngest {
  baseUrl: string
  batches: IngestOp[][]
  vouches: Array<{ request: VouchRequest; batchesBefore: number }>
  answerNext: (status: number, body?: unknown) => void
  answerNextVouch: (status: number, body?: unknown) => void
  reject: (match: (op: IngestOp) => boolean, code: IngestRejectionCode, times?: number) => void
  stale: (match: (op: IngestOp) => boolean, times?: number) => void
  forget: (externalIds: string[]) => void
  setOffList: (externalIds: string[]) => void
  failNextOffList: (status: number) => void
  reset: () => void
  stop: () => Promise<void>
}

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
