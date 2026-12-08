import type { Request, Response } from "express"
import { z } from "zod"
import { HttpError, logger, rawBodySchema, validateRequest } from "@threahq/backend-common"
import type { SlackEventIntake } from "./intake"
import { checkSlackSignature } from "./signature"

/** /apis/events-api/using-http-request-urls: Slack verifies the request URL with this challenge. */
const urlVerificationSchema = z.looseObject({ type: z.literal("url_verification"), challenge: z.string() })

function parseBody(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString("utf8"))
  } catch {
    throw new HttpError("Body is not JSON", { status: 400, code: "VALIDATION_ERROR" })
  }
}

/**
 * `POST /slack/events`, mounted behind `express.raw` so the signature covers the exact bytes. Each delivery is stored
 * and enqueued by the intake before the 2xx, so Slack's three-second budget only ever pays for two writes; the work
 * happens off the request.
 */
export function createSlackEventHandlers(deps: { signingSecret: string; intake: SlackEventIntake }) {
  return {
    receive: async (req: Request, res: Response) => {
      const rawBody = validateRequest(rawBodySchema, req.body)
      const retryNum = req.get("x-slack-retry-num") ?? null
      const check = checkSlackSignature({
        signingSecret: deps.signingSecret,
        timestamp: req.get("x-slack-request-timestamp"),
        signature: req.get("x-slack-signature"),
        rawBody,
        nowMs: Date.now(),
      })
      if (check !== "valid") {
        logger.warn({ check, retryNum }, "Refused a Slack request with a bad signature")
        throw new HttpError("Invalid Slack signature", { status: 401, code: "INVALID_SIGNATURE" })
      }

      const body = parseBody(rawBody)
      const verification = urlVerificationSchema.safeParse(body)
      if (verification.success) {
        res.json({ challenge: verification.data.challenge })
        return
      }

      const outcome = await deps.intake.receive(body, { retryNum })
      if (outcome === "other_tenant") res.set("x-slack-no-retry", "1")
      res.status(200).end()
    },
  }
}
