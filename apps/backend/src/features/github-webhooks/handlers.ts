import type { Request, Response } from "express"
import { SYSTEM_JOB_WORKSPACE_ID } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import { JobQueues, type ThreaQueueManager } from "../../lib/queue"
import { githubWebhookEventSchema } from "./config"

interface GithubWebhookHandlerDeps {
  jobQueue: ThreaQueueManager
}

export function createGithubWebhookHandlers(deps: GithubWebhookHandlerDeps) {
  return {
    async ingest(req: Request, res: Response) {
      const parsed = githubWebhookEventSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid GitHub webhook event body", { status: 400, code: "VALIDATION_ERROR" })
      }

      await deps.jobQueue.send(
        JobQueues.GITHUB_WEBHOOK_PROCESS,
        { workspaceId: SYSTEM_JOB_WORKSPACE_ID, ...parsed.data },
        { messageId: `ghwh_${parsed.data.deliveryGuid}` }
      )

      res.status(200).json({ ok: true })
    },
  }
}
