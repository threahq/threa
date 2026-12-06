/**
 * Signs and posts Slack event envelopes to a running bridge, as Slack would.
 *
 *   SLACK_SIGNING_SECRET=… bun apps/bridge/scripts/replay-events.ts <events.json> [bridge origin]
 *
 * The file holds one envelope or an array of them (apps/bridge/tests/fixtures/scenario/events.json). The origin
 * defaults to http://localhost:3031. The bridge ignores an `event_id` it has already stored.
 */
import { createHmac } from "node:crypto"

const [file, origin = "http://localhost:3031"] = process.argv.slice(2)
const signingSecret = process.env.SLACK_SIGNING_SECRET
if (!file || !signingSecret) {
  console.error("Usage: SLACK_SIGNING_SECRET=… bun apps/bridge/scripts/replay-events.ts <events.json> [bridge origin]")
  process.exit(2)
}

const parsed: unknown = await Bun.file(file).json()
const envelopes = Array.isArray(parsed) ? parsed : [parsed]
let failed = 0
for (const envelope of envelopes) {
  const body = JSON.stringify(envelope)
  const timestamp = `${Math.floor(Date.now() / 1000)}`
  const signature = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`
  const response = await fetch(`${origin}/slack/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": signature,
    },
    body,
  })
  const eventId = (envelope as { event_id?: string }).event_id ?? "(no event_id)"
  console.log(`${eventId}: HTTP ${response.status}`)
  if (!response.ok) failed += 1
}
process.exit(failed === 0 ? 0 : 1)
