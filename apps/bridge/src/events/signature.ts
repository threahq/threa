import { createHmac, timingSafeEqual } from "node:crypto"

/** Slack's replay window (/authentication/verifying-requests-from-slack). */
const MAX_SKEW_SECONDS = 300

export type SignatureCheck = "valid" | "invalid" | "stale"

/**
 * Checks `X-Slack-Signature` against `v0=` + hex HMAC-SHA256 of `v0:<X-Slack-Request-Timestamp>:<raw body>` under the
 * signing secret, and refuses a timestamp more than five minutes from now.
 */
export function checkSlackSignature(params: {
  signingSecret: string
  timestamp: string | undefined
  signature: string | undefined
  rawBody: Buffer
  nowMs: number
}): SignatureCheck {
  const { timestamp, signature } = params
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return "invalid"
  if (Math.abs(params.nowMs / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return "stale"

  const expected = Buffer.from(
    `v0=${createHmac("sha256", params.signingSecret).update(`v0:${timestamp}:`).update(params.rawBody).digest("hex")}`
  )
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected) ? "valid" : "invalid"
}
