import { describe, expect, it, mock } from "bun:test"
import { PolishScheduler, type PolishSnapshot } from "./polish-scheduler"
import type { PolishOutcome } from "./polish"

function deferred() {
  let resolve!: (value: PolishOutcome) => void
  const promise = new Promise<PolishOutcome>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const success = (markdown: string): PolishOutcome => ({
  status: "success",
  markdown,
  contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: markdown }] }] },
})

function held(key: string, revision: number, log: string[]) {
  const gate = deferred()
  const snapshot: PolishSnapshot = {
    key,
    revision,
    run: (signal) => {
      log.push(`start ${key}${revision}`)
      signal.addEventListener("abort", () => {
        log.push(`abort ${key}${revision}`)
        gate.resolve({ status: "canceled" })
      })
      return gate.promise
    },
  }
  return { snapshot, finish: () => gate.resolve(success(`${key}${revision}`)) }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("PolishScheduler", () => {
  it("should polish every window oldest first when new windows arrive during a run", async () => {
    const log: string[] = []
    const scheduler = new PolishScheduler()
    const [a, b, c] = [held("a", 1, log), held("b", 2, log), held("c", 3, log)]
    for (const { snapshot } of [a, b, c]) scheduler.scheduleLive(snapshot)
    a.finish()
    await settle()
    b.finish()
    await settle()
    expect(log).toEqual(["start a1", "start b2", "start c3"])
  })

  it("should abandon an outdated run and start the newest revision when the same window grows", async () => {
    const log: string[] = []
    const scheduler = new PolishScheduler()
    for (const revision of [1, 2, 3]) scheduler.scheduleLive(held("a", revision, log).snapshot)
    await settle()
    expect(log).toEqual(["start a1", "abort a1", "start a3"])
  })

  it("should keep a still-current run and polish the other windows beside it when the take ends", async () => {
    const log: string[] = []
    const scheduler = new PolishScheduler()
    const [live, tail] = [held("a", 1, log), held("b", 2, log)]
    scheduler.scheduleLive(live.snapshot)
    const final = scheduler.formatFinal(() => [held("a", 1, log).snapshot, tail.snapshot], 100)
    await settle()
    tail.finish()
    live.finish()
    expect({ outcomes: await final, log }).toEqual({
      outcomes: [success("a1"), success("b2")],
      log: ["start a1", "start b2"],
    })
  })

  it("should format a window again when its live run fails after the take ends", async () => {
    const outcomes: PolishOutcome[] = [{ status: "provider_error" }, success("retried")]
    const run = mock(async () => outcomes.shift()!)
    const scheduler = new PolishScheduler()
    scheduler.scheduleLive({ key: "a", revision: 1, run })
    expect(await scheduler.formatFinal(() => [{ key: "a", revision: 1, run }], 100)).toEqual([success("retried")])
  })

  it("should settle an outdated run before reading what is left when the take ends", async () => {
    const log: string[] = []
    const scheduler = new PolishScheduler()
    scheduler.scheduleLive(held("a", 1, log).snapshot)
    const latest = held("a", 2, log)
    const final = scheduler.formatFinal(() => {
      log.push("read outstanding")
      return [latest.snapshot]
    }, 100)
    await settle()
    latest.finish()
    expect({ outcomes: await final, log }).toEqual({
      outcomes: [success("a2")],
      log: ["start a1", "read outstanding", "abort a1", "read outstanding", "start a2"],
    })
  })

  it("should return canceled without waiting for the provider when final formatting is canceled", async () => {
    const scheduler = new PolishScheduler()
    const final = scheduler.formatFinal(() => [{ key: "a", revision: 1, run: () => deferred().promise }], 100)
    scheduler.cancel()
    const later = mock(async () => success("later"))
    scheduler.scheduleLive({ key: "b", revision: 2, run: later })
    expect(await final).toEqual([{ status: "canceled" }])
    expect(later).not.toHaveBeenCalled()
  })
})
