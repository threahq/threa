import { describe, test, expect } from "bun:test"
import { calculateBackoffMs } from "@threahq/backend-common"

describe("calculateBackoffMs", () => {
  test("should calculate exponential backoff without jitter when random=0", () => {
    const results = [1, 2, 3, 4, 5].map((retryCount) =>
      calculateBackoffMs({ baseMs: 1000, retryCount, random: () => 0 })
    )

    expect(results).toEqual([1000, 2000, 4000, 8000, 16000])
  })

  test("should cap at maxMs", () => {
    const result = calculateBackoffMs({
      baseMs: 1000,
      retryCount: 20,
      maxMs: 30000,
      random: () => 0,
    })

    expect(result).toBe(30000)
  })
})
