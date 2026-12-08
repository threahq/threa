import express, { type Express, type Request } from "express"
import {
  createErrorHandler,
  createRateLimit,
  DisabledAnalyticsReporter,
  getClientIp,
  HttpError,
} from "@threahq/backend-common"
import type { SlackEventIntake } from "./events/intake"
import { createSlackEventHandlers } from "./events/routes"
import { createOAuthHandlers } from "./oauth/routes"
import type { SlackOAuthService } from "./oauth/service"

/** Slack caps an event payload well below this; the limit only stops a forged body before its signature is checked. */
const EVENT_BODY_LIMIT = "1mb"

/** `signingSecret` null (Socket Mode) leaves `POST /slack/events` unmounted, so it answers 404. */
export function createApp(deps: {
  signingSecret: string | null
  intake: SlackEventIntake
  oauth: SlackOAuthService
  publicUrl: string
}): Express {
  const { signingSecret, intake } = deps
  const oauth = createOAuthHandlers(deps)
  const app = express()

  // One proxy (Railway's edge) sits in front: the client is the address it appended to X-Forwarded-For.
  app.set("trust proxy", 1)
  const installLimit = createRateLimit({
    name: "bridge-oauth",
    windowMs: 60_000,
    max: 20,
    key: (req: Request) => getClientIp(req, "unknown"),
  })

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" })
  })

  if (signingSecret !== null) {
    const events = createSlackEventHandlers({ signingSecret, intake })
    app.post("/slack/events", express.raw({ type: "*/*", limit: EVENT_BODY_LIMIT }), events.receive)
  }
  app.get("/slack/install", installLimit, oauth.install)
  app.get("/slack/connect", installLimit, oauth.connect)
  app.get("/slack/oauth/callback", installLimit, oauth.callback)

  app.use(() => {
    throw new HttpError("Not found", { status: 404, code: "NOT_FOUND" })
  })
  app.use(createErrorHandler({ analyticsReporter: new DisabledAnalyticsReporter() }))
  return app
}
