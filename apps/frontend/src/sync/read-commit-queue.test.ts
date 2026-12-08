import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  ReadCommitQueue,
  READ_COMMIT_DEBOUNCE_MS,
  READ_COMMIT_PARKED_RETRY_MS,
  READ_COMMIT_RETRY_MS,
  type ReadCommitOutcome,
} from "./read-commit-queue"

const commit =
  vi.fn<(streamId: string, lastEventId: string, opts: { partial: boolean }) => Promise<ReadCommitOutcome>>()

function makeQueue() {
  return new ReadCommitQueue({
    commitRef: { current: (streamId, lastEventId, opts) => commit(streamId, lastEventId, opts) },
  })
}

describe("ReadCommitQueue", () => {
  let queue: ReadCommitQueue

  beforeEach(() => {
    vi.useFakeTimers()
    commit.mockReset()
    commit.mockResolvedValue({ applied: true })
    queue = makeQueue()
  })

  afterEach(() => {
    queue.dispose()
    vi.useRealTimers()
  })

  it("debounces a report and commits the newest mark (coalescing per stream)", async () => {
    queue.report("stream_a", "event_1", true)
    vi.advanceTimersByTime(READ_COMMIT_DEBOUNCE_MS - 100)
    queue.report("stream_a", "event_2", false)
    vi.advanceTimersByTime(READ_COMMIT_DEBOUNCE_MS - 100)
    expect(commit).not.toHaveBeenCalled()

    vi.advanceTimersByTime(100)
    expect(commit).toHaveBeenCalledExactlyOnceWith("stream_a", "event_2", { partial: false })
    await vi.runAllTimersAsync()
    expect(queue.lastCommitted("stream_a")).toEqual({ lastEventId: "event_2", partial: false })
  })

  it("cancel drops the pending mark without committing or recording it", () => {
    queue.report("stream_a", "event_1", false)
    queue.cancel("stream_a")
    vi.advanceTimersByTime(READ_COMMIT_DEBOUNCE_MS * 2)
    expect(commit).not.toHaveBeenCalled()
    // Not committed → a later identical report is NOT deduped away.
    expect(queue.lastCommitted("stream_a")).toBeNull()
  })

  it("pagehide flushes everything pending (leaving the page skips effect cleanup)", () => {
    queue.report("stream_a", "event_a", false)
    queue.report("stream_b", "event_b", true)
    window.dispatchEvent(new Event("pagehide"))
    expect(commit).toHaveBeenCalledWith("stream_a", "event_a", { partial: false })
    expect(commit).toHaveBeenCalledWith("stream_b", "event_b", { partial: true })
  })

  it("does not record a resolved-but-not-applied commit, so the same frontier can be re-reported", async () => {
    // The server no-op'd (the event id resolved to nothing). A 200 is not a
    // commit: dedup must not block the retry that carries the real id.
    commit.mockResolvedValueOnce({ applied: false })
    queue.report("stream_a", "event_1", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)

    expect(commit).toHaveBeenCalledExactlyOnceWith("stream_a", "event_1", { partial: false })
    expect(queue.lastCommitted("stream_a")).toBeNull()

    // Clean, not failed: no retry fires on its own, and the next report commits.
    await vi.advanceTimersByTimeAsync(READ_COMMIT_PARKED_RETRY_MS)
    expect(commit).toHaveBeenCalledTimes(1)

    queue.report("stream_a", "event_1", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    expect(commit).toHaveBeenCalledTimes(2)
    expect(queue.lastCommitted("stream_a")).toEqual({ lastEventId: "event_1", partial: false })
  })

  it("drains a mark queued behind a not-applied commit", async () => {
    let releaseFirst!: () => void
    commit.mockImplementationOnce(
      () => new Promise<ReadCommitOutcome>((resolve) => (releaseFirst = () => resolve({ applied: false })))
    )
    queue.report("stream_a", "event_1", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    queue.report("stream_a", "event_2", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)

    releaseFirst()
    await vi.advanceTimersByTimeAsync(0)

    expect(commit.mock.calls).toEqual([
      ["stream_a", "event_1", { partial: false }],
      ["stream_a", "event_2", { partial: false }],
    ])
    expect(queue.lastCommitted("stream_a")).toEqual({ lastEventId: "event_2", partial: false })
  })

  it("retries a rejected request and records it only after acknowledgement", async () => {
    commit.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ applied: true })
    queue.report("stream_a", "event_1", false)

    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    expect(queue.lastCommitted("stream_a")).toBeNull()

    await vi.advanceTimersByTimeAsync(READ_COMMIT_RETRY_MS)
    expect(commit).toHaveBeenCalledTimes(2)
    expect(queue.lastCommitted("stream_a")).toEqual({ lastEventId: "event_1", partial: false })
  })

  it("serializes explicit unread behind an in-flight read and blocks reports until the pointer changes", async () => {
    let releaseRead!: () => void
    commit.mockImplementationOnce(
      () => new Promise<ReadCommitOutcome>((resolve) => (releaseRead = () => resolve({ applied: true })))
    )
    queue.report("stream_a", "event_3", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)

    const order: string[] = []
    const unread = queue.runExplicitUnread("stream_a", "event_3", async () => {
      order.push("unread")
      return "event_1"
    })
    queue.report("stream_a", "event_4", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    expect(order).toEqual([])

    releaseRead()
    await unread
    expect(order).toEqual(["unread"])

    queue.report("stream_a", "event_4", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    expect(commit).toHaveBeenCalledTimes(1)

    queue.observeReadPointer("stream_a", "event_1")
    queue.report("stream_a", "event_4", false)
    await vi.advanceTimersByTimeAsync(READ_COMMIT_DEBOUNCE_MS)
    expect(commit).toHaveBeenCalledTimes(2)
  })

  it("dispose flushes pending marks (a microtask later — it can run in render) and refuses further reports", async () => {
    queue.report("stream_a", "event_1", false)
    queue.dispose()
    expect(queue.isDisposed).toBe(true)
    // The commit is deferred out of the caller's (possibly render-phase) stack.
    expect(commit).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(commit).toHaveBeenCalledExactlyOnceWith("stream_a", "event_1", { partial: false })

    queue.report("stream_a", "event_2", false)
    vi.advanceTimersByTime(READ_COMMIT_DEBOUNCE_MS * 2)
    expect(commit).toHaveBeenCalledTimes(1)

    // The pagehide listener is gone with the dispose.
    window.dispatchEvent(new Event("pagehide"))
    expect(commit).toHaveBeenCalledTimes(1)
  })
})
