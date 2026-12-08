import express, { type Express, type Request } from "express"
import type { Pool } from "pg"
import {
  createErrorHandler,
  createRateLimit,
  getClientIp,
  HttpError,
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

  // One proxy (Railway's edge) sits in front: the client is the address it appended to X-Forwarded-For. Anything a
  // client put earlier in that header is ignored, so it cannot pick its own rate-limit bucket.
  app.set("trust proxy", 1)
  const ipKey = (req: Request) => getClientIp(req, "unknown")
  // A device polls every few seconds; an office NAT with a dozen devices signing in at once must not trip this.
  const oauthLimit = createRateLimit({ name: "memory-oauth", windowMs: 60_000, max: 300, key: ipKey })
  // The pages take the short user code, so their budget is far smaller than the device's polling budget.
  const pageLimit = createRateLimit({ name: "memory-connect-pages", windowMs: 60_000, max: 20, key: ipKey })
  // Each search or recall spends model calls on the operator's provider key. Keyed by person, not address or key: an
  // office shares one address, and one person may hold several keys. Threa's own search limit is 30 a minute.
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
  app.get("/readyz", async (_req, res) => {
    await deps.pool.query("SELECT 1")
    res.json({ status: "ok" })
  })

  // Ahead of the default JSON parser, whose smaller limit would refuse a full batch before the key is checked.
  app.use("/api/ingest", requirePrincipal("integration"))
  app.post("/api/ingest/v1/batch", express.json({ limit: INGEST_BODY_LIMIT }), ingest.applyBatch)
  app.get("/api/ingest/v1/containers/off", ingest.listOffContainers)

  app.use(express.json())

  app.post("/api/ingest/v1/vouch", connect.vouch)
  app.post("/api/oauth/device_authorization", oauthLimit, form, connect.authorize)
  app.post("/api/oauth/token", oauthLimit, form, connect.token)
  app.get("/connect", pageLimit, connect.page)
  app.post("/connect", pageLimit, form, connect.confirm)
  app.get("/connect/finish", pageLimit, connect.finish)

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
