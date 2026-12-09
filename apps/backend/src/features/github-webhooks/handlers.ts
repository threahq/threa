import type { Request, Response } from "express"
import { HttpError } from "../../lib/errors"
import { JobQueues, type ThreaQueueManager } from "../../lib/queue"
import { githubWebhookEventSchema } from "./config"

interface GithubWebhookHandlerDeps {
  jobQueue: ThreaQueueManager
}

const SYSTEM_WORKSPACE_ID = "system"

export function createGithubWebhookHandlers(deps: GithubWebhookHandlerDeps) {
  return {
    async ingest(req: Request, res: Response) {
      const parsed = githubWebhookEventSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid GitHub webhook event body", { status: 400, code: "VALIDATION_ERROR" })
      }

      await deps.jobQueue.send(
        JobQueues.GITHUB_WEBHOOK_PROCESS,
        { workspaceId: SYSTEM_WORKSPACE_ID, ...parsed.data },
        { messageId: `ghwh_${parsed.data.deliveryGuid}` }
      )

      res.status(200).json({ ok: true })
    },
  }
}
