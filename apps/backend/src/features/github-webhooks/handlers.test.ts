import { describe, expect, mock, test } from "bun:test"
import type { Request, Response } from "express"
import { createGithubWebhookHandlers } from "./handlers"
import { SYSTEM_JOB_WORKSPACE_ID } from "@threahq/backend-common"
import { JobQueues, type ThreaQueueManager } from "../../lib/queue"

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(payload: unknown) {
      res.body = payload
      return res
    },
  }
  return res as unknown as Response & { statusCode: number; body: unknown }
}

function fakeJobQueue() {
  return { send: mock(async () => "q_1") } as unknown as ThreaQueueManager & { send: ReturnType<typeof mock> }
}

const validBody = {
  deliveryGuid: "guid-123",
  eventType: "pull_request",
  action: "opened",
  installationId: "42",
  repositoryFullName: "acme/widgets",
  payload: { pull_request: { number: 1 } },
}

describe("github webhook ingest handler", () => {
  test("enqueues a process job keyed on the delivery guid and returns 200", async () => {
    const jobQueue = fakeJobQueue()
    const handlers = createGithubWebhookHandlers({ jobQueue })
    const res = fakeRes()

    await handlers.ingest({ body: validBody } as Request, res)

    expect(jobQueue.send).toHaveBeenCalledWith(
      JobQueues.GITHUB_WEBHOOK_PROCESS,
      { workspaceId: SYSTEM_JOB_WORKSPACE_ID, ...validBody },
      { messageId: "ghwh_guid-123" }
    )
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ ok: true })
  })

  test("rejects a body that does not match the wire shape", async () => {
    const jobQueue = fakeJobQueue()
    const handlers = createGithubWebhookHandlers({ jobQueue })

    await expect(handlers.ingest({ body: { eventType: "pull_request" } } as Request, fakeRes())).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    })
    expect(jobQueue.send).not.toHaveBeenCalled()
  })
})
