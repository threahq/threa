import { PERF_CAPTURE_MAX_SAMPLES } from "@threahq/types"
import { afterEach, describe, expect, it, vi } from "vitest"
import { isCaptureArmed, PerfCapture } from "./capture"

describe("PerfCapture ring buffer", () => {
  it("evicts the oldest samples past the cap", () => {
    const capture = new PerfCapture()
    for (let i = 0; i < 2100; i++) capture.mark("catchup.entryApply", i)

    const samples = capture.snapshot()
    expect(samples).toHaveLength(2000)
    expect(samples[0]?.value).toBe(100)
    expect(samples[samples.length - 1]?.value).toBe(2099)
  })

  it("keeps one-shot bootstrap marks that the ring would have evicted", () => {
    const capture = new PerfCapture()
    capture.mark("bootstrap.rowsWritten", 7)
    for (let i = 0; i < 5000; i++) capture.mark("catchup.entryApply", i)

    const samples = capture.snapshot()
    expect(samples.find((s) => s.name === "bootstrap.rowsWritten")?.value).toBe(7)
    expect(samples.length).toBeLessThanOrEqual(PERF_CAPTURE_MAX_SAMPLES)
  })

  it("should acknowledge only samples from the supplied snapshot", () => {
    const capture = new PerfCapture()
    capture.mark("bootstrap.tx", 1)
    capture.mark("stream.eventApply", 2)
    const uploaded = capture.snapshot()
    capture.mark("stream.eventApply", 3)

    capture.acknowledge(uploaded)

    expect(capture.snapshot().map((sample) => sample.value)).toEqual([3])
  })
})

describe("draft mark timestamp quantization", () => {
  it("coarsens draft.* timestamps to whole seconds and leaves values precise", () => {
    const capture = new PerfCapture()
    capture.mark("draft.stagedChars", 1234)
    capture.mark("bootstrap.tx", 1)

    const samples = capture.snapshot()
    const draft = samples.find((s) => s.name === "draft.stagedChars")
    const other = samples.find((s) => s.name === "bootstrap.tx")
    expect(draft && draft.at % 1000).toBe(0)
    expect(draft?.value).toBe(1234)
    expect(other && other.at % 1000).not.toBe(0)
  })
})

describe("isCaptureArmed", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should report disarmed when localStorage access throws", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("The operation is insecure.", "SecurityError")
    })

    expect(isCaptureArmed()).toBe(false)
  })
})
