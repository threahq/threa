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
