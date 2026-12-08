import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test"
import { QueueRepository, type Job } from "@threahq/backend-common"
import { JobQueues } from "../../lib/queue"
import type { LinkFaviconEnsureJobData } from "../../lib/queue/job-queue"
import * as config from "./config"
import { createLinkFaviconEnsureWorker, enqueueDocLinkFaviconEnsures, linkFaviconEnsureQueueId } from "./favicon-ensure"
import { LinkFaviconRepository } from "./favicon-repository"
import { LinkFaviconService } from "./favicon-service"

afterEach(() => {
  mock.restore()
  setSystemTime()
})

describe("enqueueDocLinkFaviconEnsures", () => {
  const NOW = new Date("2026-05-12T10:00:00Z")
  const WINDOW_MS = 600_000

  function setup(uncached: Array<{ host: string; origin: string }>) {
    setSystemTime(NOW)
    const list = spyOn(LinkFaviconRepository, "listUncachedDocLinkOrigins").mockResolvedValue(uncached)
    spyOn(config, "getAppOrigins").mockReturnValue(["https://app.threa.example"])
    const batchInsert = spyOn(QueueRepository, "batchInsert").mockResolvedValue([])
    const enqueue = (blockIds: string[]) =>
      enqueueDocLinkFaviconEnsures({} as any, { workspaceId: "ws_test", docId: "stream_doc", blockIds })
    const queued = () => batchInsert.mock.calls.flatMap(([, messages]) => messages)
    return { list, queued, enqueue }
  }

  test("should queue one ensure job per uncached host on the touched blocks and none for the app's own origin", async () => {
    const { list, queued, enqueue } = setup([
      { host: "app.threa.example", origin: "https://app.threa.example" },
      { host: "example.com", origin: "https://example.com" },
      { host: "dev.test:8080", origin: "http://dev.test:8080" },
    ])

    await enqueue(["blk_1"])

    const job = (host: string, pageUrl: string) => ({
      id: linkFaviconEnsureQueueId("ws_test", "stream_doc", host, NOW.getTime()),
      queueName: JobQueues.LINK_FAVICON_ENSURE,
      workspaceId: "ws_test",
      payload: { workspaceId: "ws_test", docId: "stream_doc", pageUrl },
      processAfter: NOW,
      insertedAt: NOW,
    })
    expect({ list: list.mock.calls.map((call) => call.slice(1)), queued: queued() }).toEqual({
      list: [["ws_test", "stream_doc", ["blk_1"]]],
      queued: [job("example.com", "https://example.com/"), job("dev.test:8080", "http://dev.test:8080/")],
    })
  })

  test("should collapse ids for one doc and host within a window and split them across windows and docs", () => {
    const start = Math.floor(NOW.getTime() / WINDOW_MS) * WINDOW_MS
    const id = (docId: string, nowMs: number) => linkFaviconEnsureQueueId("ws", docId, "h", nowMs)
    expect({
      same: id("d1", start) === id("d1", start + WINDOW_MS - 1),
      next: id("d1", start) === id("d1", start + WINDOW_MS),
      otherDoc: id("d1", start) === id("d2", start),
    }).toEqual({ same: true, next: false, otherDoc: false })
  })
})

describe("createLinkFaviconEnsureWorker", () => {
  const job = {
    id: "job_1",
    data: { workspaceId: "ws_1", docId: "stream_doc", pageUrl: "https://example.com/" },
  } as Job<LinkFaviconEnsureJobData>

  function htmlResponse(html: string): Response {
    const response = new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    Object.defineProperty(response, "url", { value: "https://example.com/" })
    return response
  }

  function setup() {
    const linkFaviconService = new LinkFaviconService({ pool: {} as any })
    const ensureForDoc = spyOn(linkFaviconService, "ensureForDoc").mockResolvedValue()
    return { worker: createLinkFaviconEnsureWorker({ linkFaviconService }), ensureForDoc }
  }

  test("should ensure the page's declared icon when the page declares one", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      htmlResponse('<html><head><link rel="icon" href="https://cdn.example.com/icon.png"></head></html>')
    )
    const { worker, ensureForDoc } = setup()

    await worker(job)

    expect(ensureForDoc.mock.calls).toEqual([
      ["ws_1", "stream_doc", "https://example.com/", "https://cdn.example.com/icon.png"],
    ])
  })
})
