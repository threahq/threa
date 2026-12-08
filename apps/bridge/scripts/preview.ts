/**
 * Shows what an install of a user token would backfill, before anything is ingested: the conversations the token can
 * read, which are on SLACK_CHANNEL_ALLOWLIST, and for those the messages in the 30-day window. Reads Slack only; it
 * opens no database, sends nothing to memory and calls no model. The token is read from stdin, never argv:
 *
 *   bun run --cwd apps/bridge preview      (paste the xoxp- token, then Enter and Ctrl-D)
 */
import { loadPreviewConfig } from "../src/config"
import { previewBackfill, renderBackfillPreview } from "../src/reconcile/preview"
import { SlackClient } from "../src/slack/client"
import { MethodLimiter } from "../src/slack/limiter"

const { channelAllowlist } = loadPreviewConfig(process.env)
const token = (await Bun.stdin.text()).trim()
if (!token.startsWith("xoxp-")) {
  console.error("Expected a user token (xoxp-…) on stdin")
  process.exit(1)
}
const preview = await previewBackfill(
  { slack: new SlackClient({ limiter: new MethodLimiter() }), channelAllowlist, nowMs: Date.now() },
  token
)
process.stdout.write(renderBackfillPreview(preview))
