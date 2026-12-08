import { describe, expect, it, mock } from "bun:test"
import { createGiphyHandlers } from "./handlers"
import type { GiphyService } from "./service"

function createResponse() {
  const res: {
    statusCode?: number
    body?: unknown
    headers: Record<string, string>
    status: ReturnType<typeof mock>
    json: ReturnType<typeof mock>
    send: ReturnType<typeof mock>
    setHeader: ReturnType<typeof mock>
  } = {
    headers: {},
  } as never
  res.status = mock((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = mock((body: unknown) => {
    res.body = body
    return res
  })
  res.send = mock((body: unknown) => {
    res.body = body
    return res
  })
  res.setHeader = mock((key: string, value: string) => {
    res.headers[key] = value
    return res
  })
  return res
}

/** Captures the error forwarded to Express's error middleware via `next(err)`. */
function createNext() {
  const calls: unknown[] = []
  const next = mock((err?: unknown) => {
    calls.push(err)
  })
  return { next, errorStatus: () => (calls[0] as { status?: number } | undefined)?.status }
}

describe("giphy handlers", () => {
  it("forwards a 404 HttpError for search when the feature is disabled", async () => {
    const giphyService = {
      isEnabled: mock(() => false),
      search: mock(() => Promise.resolve({ items: [], nextOffset: null })),
    } as unknown as GiphyService
    const handlers = createGiphyHandlers({ giphyService })
    const res = createResponse()
    const { next, errorStatus } = createNext()

    await handlers.search({ query: { q: "cats" } } as never, res as never, next as never)

    expect(errorStatus()).toBe(404)
    expect(giphyService.search).not.toHaveBeenCalled()
  })
})
