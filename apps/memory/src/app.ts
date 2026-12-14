import express, { type Express, type Request, type RequestHandler } from "express"
import type { Pool } from "pg"
import {
  createErrorHandler,
  createRateLimit,
  getClientIp,
  HttpError,
  withSystemScope,
  type AnalyticsReporter,
} from "@threahq/backend-common"
import type { KeyService } from "./auth/key-service"
import { createRequirePrincipal, principalOf } from "./auth/middleware"
import { createChannelHandlers } from "./channels/handlers"
import type { ChannelService } from "./channels/service"
import { createConnectHandlers } from "./connect/handlers"
import type { ConnectService } from "./connect/service"
import { createIngestHandlers } from "./ingest/handlers"
import type { IngestService } from "./ingest/service"
import { createQueryHandlers } from "./query/handlers"
import type { MemoQueryService } from "./query/service"

const INGEST_BODY_LIMIT = "5mb"

const systemScope: RequestHandler = (_req, _res, next) => withSystemScope(next)
const QUERY_RATE_LIMIT_MAX = 30

export function createApp(deps: {
  pool: Pool
  keys: KeyService
  ingestService: IngestService
  memoQueryService: MemoQueryService
  channelService: ChannelService
  connectService: ConnectService | null
  analyticsReporter: AnalyticsReporter
  queryRateLimitMax?: number
}): Express {
  const requirePrincipal = createRequirePrincipal(deps.keys)
  const ingest = createIngestHandlers({ ingestService: deps.ingestService })
  const query = createQueryHandlers({ memoQueryService: deps.memoQueryService })
  const channels = createChannelHandlers({ channelService: deps.channelService })
  const connect = createConnectHandlers({ connectService: deps.connectService })
  const app = express()

  app.set("trust proxy", 1)
  const ipKey = (req: Request) => getClientIp(req, "unknown")
  const oauthLimit = createRateLimit({ name: "memory-oauth", windowMs: 60_000, max: 300, key: ipKey })
  const pageLimit = createRateLimit({ name: "memory-connect-pages", windowMs: 60_000, max: 20, key: ipKey })
  const queryLimit = createRateLimit({
    name: "memory-query",
    windowMs: 60_000,
    max: deps.queryRateLimitMax ?? QUERY_RATE_LIMIT_MAX,
    key: (req) => principalOf(req, "user").userId,
  })
  const form = express.urlencoded({ extended: false })

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" })
  })
  app.get("/readyz", systemScope, async (_req, res) => {
    await deps.pool.query("SELECT 1")
    res.json({ status: "ok" })
  })

  app.use("/api/ingest", requirePrincipal("integration"))
  app.post("/api/ingest/v1/batch", express.json({ limit: INGEST_BODY_LIMIT }), ingest.applyBatch)
  app.get("/api/ingest/v1/containers/off", ingest.listOffContainers)

  app.use(express.json())

  app.post("/api/ingest/v1/vouch", connect.vouch)
  app.post("/api/oauth/device_authorization", systemScope, oauthLimit, form, connect.authorize)
  app.post("/api/oauth/token", systemScope, oauthLimit, form, connect.token)
  app.get("/connect", systemScope, pageLimit, connect.page)
  app.post("/connect", systemScope, pageLimit, form, connect.confirm)
  app.get("/connect/finish", systemScope, pageLimit, connect.finish)

  const workspace = express.Router({ mergeParams: true })
  workspace.get("/me", (req, res) => {
    const { workspaceId, userId } = principalOf(req, "user")
    res.json({ data: { kind: "user", workspaceId, userId } })
  })
  workspace.delete("/keys/current", async (req, res) => {
    await deps.keys.revokePersonalKey(principalOf(req, "user"))
    res.status(204).end()
  })
  workspace.post("/search", query.searchMessages)
  workspace.post("/memos/search", query.searchMemos)
  workspace.post("/memos/recall", query.recallMemos)
  workspace.get("/memos/:memoId", query.getMemo)
  workspace.get("/conversations", query.listConversations)
  workspace.get("/conversations/:conversationId", query.getConversation)
  workspace.get("/channels", channels.list)
  workspace.patch("/channels/:channelId", channels.setMemoryMode)
  app.use("/api/v1/workspaces/:workspaceId", requirePrincipal("user"), queryLimit, workspace)

  app.use(() => {
    throw new HttpError("Not found", { status: 404, code: "NOT_FOUND" })
  })
  app.use(createErrorHandler({ analyticsReporter: deps.analyticsReporter }))
  return app
}
