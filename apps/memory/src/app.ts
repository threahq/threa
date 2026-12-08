import express, { type Express } from "express"
import type { Pool } from "pg"
import { createErrorHandler, createRateLimit, HttpError, type AnalyticsReporter } from "@threahq/backend-common"
import type { KeyService } from "./auth/key-service"
import { createRequirePrincipal, principalOf } from "./auth/middleware"
import { createIngestHandlers } from "./ingest/handlers"
import type { IngestService } from "./ingest/service"
import { createQueryHandlers } from "./query/handlers"
import type { MemoQueryService } from "./query/service"

const INGEST_BODY_LIMIT = "5mb"
const QUERY_RATE_LIMIT_MAX = 30

export function createApp(deps: {
  pool: Pool
  keys: KeyService
  ingestService: IngestService
  memoQueryService: MemoQueryService
  analyticsReporter: AnalyticsReporter
  queryRateLimitMax?: number
}): Express {
  const requirePrincipal = createRequirePrincipal(deps.keys)
  const ingest = createIngestHandlers({ ingestService: deps.ingestService })
  const query = createQueryHandlers({ memoQueryService: deps.memoQueryService })
  const app = express()

  // Each search or recall spends model calls on the operator's provider key. Keyed by personal key, not address:
  // an office shares one address. Threa's own search limit is 30 a minute.
  const queryLimit = createRateLimit({
    name: "memory-query",
    windowMs: 60_000,
    max: deps.queryRateLimitMax ?? QUERY_RATE_LIMIT_MAX,
    key: (req) => principalOf(req, "user").keyId,
  })

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" })
  })
  app.get("/readyz", async (_req, res) => {
    await deps.pool.query("SELECT 1")
    res.json({ status: "ok" })
  })

  // Ahead of the default JSON parser, whose smaller limit would refuse a full batch before the key is checked.
  app.use("/api/ingest", requirePrincipal("integration"))
  app.post("/api/ingest/v1/batch", express.json({ limit: INGEST_BODY_LIMIT }), ingest.applyBatch)

  app.use(express.json())

  const workspace = express.Router({ mergeParams: true })
  workspace.get("/me", (req, res) => {
    const { workspaceId, userId } = principalOf(req, "user")
    res.json({ data: { kind: "user", workspaceId, userId } })
  })
  workspace.post("/memos/search", query.searchMemos)
  workspace.post("/memos/recall", query.recallMemos)
  workspace.get("/memos/:memoId", query.getMemo)
  app.use("/api/v1/workspaces/:workspaceId", requirePrincipal("user"), queryLimit, workspace)

  app.use(() => {
    throw new HttpError("Not found", { status: 404, code: "NOT_FOUND" })
  })
  app.use(createErrorHandler({ analyticsReporter: deps.analyticsReporter }))
  return app
}
