import express, { type Express } from "express"
import type { Pool } from "pg"
import { createErrorHandler, HttpError, type AnalyticsReporter } from "@threahq/backend-common"
import type { KeyService } from "./auth/key-service"
import { createRequirePrincipal, principalOf } from "./auth/middleware"
import { createIngestHandlers } from "./ingest/handlers"
import type { IngestService } from "./ingest/service"
import { createQueryHandlers } from "./query/handlers"
import type { MemoQueryService } from "./query/service"

const INGEST_BODY_LIMIT = "5mb"

export function createApp(deps: {
  pool: Pool
  keys: KeyService
  ingestService: IngestService
  memoQueryService: MemoQueryService
  analyticsReporter: AnalyticsReporter
}): Express {
  const requirePrincipal = createRequirePrincipal(deps.keys)
  const ingest = createIngestHandlers({ ingestService: deps.ingestService })
  const query = createQueryHandlers({ memoQueryService: deps.memoQueryService })
  const app = express()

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
  app.use("/api/v1/workspaces/:workspaceId", requirePrincipal("user"), workspace)

  app.use(() => {
    throw new HttpError("Not found", { status: 404, code: "NOT_FOUND" })
  })
  app.use(createErrorHandler({ analyticsReporter: deps.analyticsReporter }))
  return app
}
